import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { saveMedia, deleteMedia, projectTextPath } from '@/lib/media/store';
import { createIgnoreMatcher } from '@/lib/media/projectIgnore';
import { findSecrets, redactSecrets } from '@/lib/media/projectSecrets';
import { planFolderUpload, readPickedDirectory, zipFolderPlan } from '@/lib/media/folderUpload';
import { parseNumber, queryTable, sheetsOf } from '@/lib/chat-edit/projectTables';
import { runProjectTool, runViewProjectPdfPagesTool } from '@/lib/chat-edit/projectTools';
import { summarizeProjectActivity } from '@/app/editor/ProjectCoverageCard';
import type { ProjectActivity } from '@/lib/media/types';

/** A one-page PDF: a large title line, a smaller body with a DOI, and an Info dictionary. */
function makePdf(title: string, body: string[], info: Record<string, string>): Buffer {
    const escape = (text: string) => text.replace(/[\\()]/g, '\\$&');
    const stream = [`BT /F1 20 Tf 72 720 Td (${escape(title)}) Tj ET`, ...body.map((line, i) => `BT /F1 11 Tf 72 ${690 - i * 16} Td (${escape(line)}) Tj ET`)].join('\n');
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
        `<< ${Object.entries(info).map(([key, value]) => `/${key} (${escape(value)})`).join(' ')} >>`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
}

/** A PDF whose pages are the given content streams; a page drawn only with shapes has no text, like a scan. */
function makePagesPdf(streams: string[]): Buffer {
    const pageIds = streams.map((_, i) => 4 + i * 2);
    const objects: string[] = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${streams.length} >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    streams.forEach((stream, i) => {
        objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`);
        objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    });
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
}

const TEXT_PAGE = 'BT /F1 12 Tf 72 700 Td (Resultados del estudio sobre aprendizaje autonomo en la universidad) Tj ET';
const SCAN_PAGE = '0 0 1 rg 72 500 300 200 re f';

/** The smallest Word document mammoth reads: one paragraph per line. */
async function makeDocx(paragraphs: string[]): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    const body = paragraphs.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('');
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function makeXlsx(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Ventas" sheetId="1" r:id="rId1"/><sheet name="Notas" sheetId="2" r:id="rId2"/></sheets></workbook>');
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>');
    zip.file('xl/sharedStrings.xml', '<sst><si><t>Región</t></si><si><t>Mes</t></si><si><t>Monto</t></si><si><t>Norte</t></si><si><t>Sur</t></si><si><t>Fecha</t></si><si><r><t>Revisar</t></r><r><t xml:space="preserve"> cifras</t></r></si></sst>');
    zip.file('xl/styles.xml', '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>');
    const row = (r: number, cells: string) => `<row r="${r}">${cells}</row>`;
    zip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>${[
        row(1, '<c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>5</v></c>'),
        row(2, '<c r="A2" t="s"><v>3</v></c><c r="B2"><v>1</v></c><c r="C2"><v>100.5</v></c><c r="D2" s="1"><v>46023</v></c>'),
        row(3, '<c r="A3" t="s"><v>4</v></c><c r="B3"><v>1</v></c><c r="C3"><v>80</v></c><c r="D3" s="1"><v>46024</v></c>'),
        row(4, '<c r="A4" t="s"><v>3</v></c><c r="B4"><v>2</v></c><c r="C4"><v>120</v></c><c r="D4" s="1"><v>46054</v></c>'),
    ].join('')}</sheetData></worksheet>`);
    zip.file('xl/worksheets/sheet2.xml', `<worksheet><sheetData>${row(1, '<c r="A1" t="s"><v>6</v></c><c r="C1" t="inlineStr"><is><t>texto, con coma</t></is></c>')}</sheetData></worksheet>`);
    zip.file('docProps/core.xml', '<cp:coreProperties><dc:title>Ventas 2026</dc:title><dc:creator>Ana Pérez</dc:creator><dcterms:created>2026-02-01T00:00:00Z</dcterms:created></cp:coreProperties>');
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function makePptx(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('ppt/presentation.xml', '<p:presentation xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>');
    zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId2" Target="slides/slide2.xml"/><Relationship Id="rId3" Target="slides/slide1.xml"/></Relationships>');
    zip.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Introducción</a:t></a:r></a:p><a:p><a:pPr/><a:r><a:t>Objetivo </a:t></a:r><a:r><a:t>del curso</a:t></a:r></a:p></p:sld>');
    zip.file('ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Id="rId1" Target="../notesSlides/notesSlide1.xml"/></Relationships>');
    zip.file('ppt/notesSlides/notesSlide1.xml', '<p:notes><a:p><a:r><a:t>Saludar al grupo</a:t></a:r></a:p><a:p><a:r><a:t>1</a:t></a:r></a:p></p:notes>');
    zip.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Conclusiones</a:t></a:r></a:p></p:sld>');
    return zip.generateAsync({ type: 'nodebuffer' });
}

let dir = '';
// Indexing a folder loads the PDF, Word and spreadsheet readers on first use; loading them here
// keeps that cold start out of the test timeout.
beforeAll(() => Promise.all([import('@/lib/media/projectArchive'), import('@/lib/media/projectDocuments'), import('@/lib/media/docxMarkdown'), import('@/lib/referenceTools')]));
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-folder-')); vi.stubEnv('APA_EDITOR_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });

async function folderZip(files: Record<string, string | Buffer>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(`tesis/${name}`, content);
    return zip.generateAsync({ type: 'nodebuffer' });
}

describe('.gitignore and credentials', () => {
    it('follows git rules for patterns, folders and negations', () => {
        const ignored = createIgnoreMatcher([
            { path: '.gitignore', content: '# comentario\n*.log\n/build\ndatos/privado/\n!importante.log\n**/tmp/**\n' },
            { path: 'docs/.gitignore', content: 'borradores/\n' },
        ]);
        expect(ignored('app.log')).toBe(true);
        expect(ignored('sub/app.log')).toBe(true);
        expect(ignored('importante.log')).toBe(false);
        expect(ignored('build/index.js')).toBe(true);
        expect(ignored('src/build/index.js')).toBe(false);
        expect(ignored('datos/privado/x.csv')).toBe(true);
        expect(ignored('a/tmp/b/c.txt')).toBe(true);
        expect(ignored('docs/borradores/v1.md')).toBe(true);
        expect(ignored('borradores/v1.md')).toBe(false);
        expect(ignored('src/main.ts')).toBe(false);
    });

    it('finds real credentials, skips placeholders and hides them keeping line numbers', () => {
        const text = [
            'const key = "AKIAABCDEFGHIJKLMNOP";',
            'password: "changeme"',
            'API_KEY = "s3cr3t-valor-real-123"',
            'url = "postgres://admin:Sup3rClave@db:5432/app"',
            '-----BEGIN RSA PRIVATE KEY-----',
            'MIIEowIBAAKCAQEA',
            '-----END RSA PRIVATE KEY-----',
            'fin',
        ].join('\n');
        const found = findSecrets(text);
        expect(found.map(f => f.kind)).toEqual(['clave de AWS', 'contraseña o clave asignada', 'contraseña en una URL de conexión', 'clave privada']);
        expect(found.map(f => f.line)).toEqual([1, 3, 4, 5]);
        const { text: hidden, count } = redactSecrets(text);
        expect(count).toBe(4);
        expect(hidden).not.toMatch(/AKIA|s3cr3t|Sup3rClave|MIIE/);
        expect(hidden).toContain('password: "changeme"');
        expect(hidden.split('\n')).toHaveLength(text.split('\n').length);
        expect(hidden.split('\n')[7]).toBe('fin');
    });
});

describe('folder review in the browser', () => {
    it('leaves out dependencies and .gitignore matches, and unchecks files with credentials', async () => {
        const file = (name: string, content: string) => ({ path: `proyecto/${name}`, file: new File([content], name.split('/').pop()!) });
        const plan = await planFolderUpload([
            file('README.md', '# Hola'),
            file('.gitignore', 'salida/\n'),
            file('salida/reporte.txt', 'generado'),
            file('node_modules/x/index.js', 'x'),
            file('src/config.js', 'const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB";'),
            file('datos/ventas.csv', 'a,b\n1,2'),
        ]);
        const byPath = Object.fromEntries(plan.files.map(item => [item.path, item]));
        expect(plan.root).toBe('proyecto');
        expect(byPath['README.md'].include).toBe(true);
        expect(byPath['salida/reporte.txt']).toMatchObject({ include: false, gitignored: true });
        expect(byPath['node_modules/x/index.js']).toMatchObject({ include: false, skip: 'dependencias o compilados' });
        expect(byPath['src/config.js'].include).toBe(false);
        expect(byPath['src/config.js'].secrets?.[0]).toContain('token de GitHub');
        expect(byPath['datos/ventas.csv'].category).toBe('data');

        const zipped = await zipFolderPlan(plan, new Set(['README.md', 'datos/ventas.csv']));
        const zip = await JSZip.loadAsync(Buffer.from(await zipped.arrayBuffer()));
        expect(Object.keys(zip.files).filter(name => !zip.files[name].dir).sort()).toEqual(['proyecto/README.md', 'proyecto/datos/ventas.csv']);
    });

    it('walks a picked folder without opening dependency folders', async () => {
        type Node = { kind: 'file'; name: string; getFile(): Promise<File> } | { kind: 'directory'; name: string; values(): AsyncIterable<Node> };
        const opened: string[] = [];
        const fileNode = (name: string): Node => ({ kind: 'file', name, getFile: async () => new File(['x'], name) });
        const dirNode = (name: string, children: Node[]): Node => ({
            kind: 'directory', name,
            values: async function* () { opened.push(name); yield* children; },
        });
        const root = dirNode('proyecto', [fileNode('README.md'), dirNode('src', [fileNode('app.ts')]), dirNode('node_modules', [fileNode('dep.js')]), dirNode('.git', [fileNode('HEAD')])]);
        const files = await readPickedDirectory(root as Parameters<typeof readPickedDirectory>[0]);
        expect(files.map(item => item.path).sort()).toEqual(['proyecto/README.md', 'proyecto/src/app.ts']);
        expect(opened).toEqual(['proyecto', 'src']);
    });
});

describe('documents inside an uploaded folder', () => {
    it('extracts PDF, Word, Excel and PowerPoint text and their bibliographic hints', async () => {
        const docx = await makeDocx(['Marco teórico', 'El aprendizaje autónomo mejora la retención.']);
        const pdf = makePdf('Machine Learning in Higher Education', ['Juan Usuga and Maria Lopez', 'Published: 12 March 2021', 'https://doi.org/10.1016/j.compedu.2021.104211.'], { Title: 'Microsoft Word - final.docx', Author: 'Juan Usuga; Maria Lopez', CreationDate: 'D:20200101' });
        const folder = await saveMedia(await folderZip({
            'capitulos/marco.docx': docx,
            'articulos/ml.pdf': pdf,
            'datos/ventas.xlsx': await makeXlsx(),
            'clase.pptx': await makePptx(),
            'notas.md': '# Notas',
            'viejo.doc': 'binario',
        }), 'tesis.zip', 'application/zip');
        const files = Object.fromEntries(folder.project!.files.map(file => [file.path, file]));
        expect(folder.project!.extracted).toBe(true);
        expect(await fs.stat(projectTextPath(folder.id))).toBeTruthy();
        expect(files['viejo.doc']).toBeUndefined();
        expect(folder.project!.omitted).toBe(1);

        expect(files['articulos/ml.pdf']).toMatchObject({ kind: 'document', format: 'pdf', meta: { pages: 1, title: 'Machine Learning in Higher Education', doi: '10.1016/j.compedu.2021.104211', year: 2021, authors: ['Juan Usuga', 'Maria Lopez'] } });
        expect(files['datos/ventas.xlsx']).toMatchObject({ kind: 'document', format: 'xlsx', table: true, meta: { title: 'Ventas 2026', sheets: [{ name: 'Ventas', rows: 4, columns: 4 }, { name: 'Notas', rows: 1, columns: 3 }] } });
        expect(files['clase.pptx'].meta?.slides).toBe(2);

        const ids = [folder.id];
        const read = (p: string) => runProjectTool({ name: 'project_read_file', args: { id: folder.id, path: p } }, ids);
        expect(await read('capitulos/marco.docx')).toContain('El aprendizaje autónomo mejora la retención.');
        expect(await read('articulos/ml.pdf')).toMatch(/\[Página 1\][\s\S]*Machine Learning in Higher Education/);
        const sheet = await read('datos/ventas.xlsx');
        expect(sheet).toContain('## Hoja: Ventas');
        expect(sheet).toContain('Norte,1,100.5,2026-01-01');
        expect(sheet).toContain('Revisar cifras,,"texto, con coma"');
        const slides = await read('clase.pptx');
        expect(slides.indexOf('Introducción')).toBeLessThan(slides.indexOf('Conclusiones'));
        expect(slides).toContain('Objetivo del curso');
        expect(slides).toContain('Notas del orador: Saludar al grupo');

        const found = await runProjectTool({ name: 'project_search', args: { id: folder.id, query: 'higher education' } }, ids);
        expect(found).toContain('articulos/ml.pdf:2 (p. 1)');
        const references = await runProjectTool({ name: 'project_references', args: { id: folder.id } }, ids);
        expect(references).toContain('DOI: 10.1016/j.compedu.2021.104211');
        expect(references).toContain('3 documento(s); 1 con DOI');

        await deleteMedia(folder.id);
        await expect(fs.stat(projectTextPath(folder.id))).rejects.toThrow();
    }, 60_000);

    it('hides credentials when the agent reads or searches a file', async () => {
        const folder = await saveMedia(await folderZip({ 'config.py': 'DB = "postgres://app:ClaveReal99@db/app"\nDEBUG = True\n' }), 'tesis.zip', 'application/zip');
        expect(folder.project!.files[0].secrets).toBe(1);
        const read = await runProjectTool({ name: 'project_read_file', args: { id: folder.id, path: 'config.py' } }, [folder.id]);
        expect(read).not.toContain('ClaveReal99');
        expect(read).toContain('[credencial oculta]');
        expect(read).toContain('Se ocultaron 1 credencial');
        const search = await runProjectTool({ name: 'project_search', args: { id: folder.id, query: 'postgres' } }, [folder.id]);
        expect(search).not.toContain('ClaveReal99');
    });

    it('applies the folder .gitignore to ZIPs uploaded directly', async () => {
        const folder = await saveMedia(await folderZip({ '.gitignore': 'privado/\n', 'privado/notas.md': 'secreto', 'leeme.md': 'hola' }), 'tesis.zip', 'application/zip');
        expect(folder.project!.files.map(file => file.path)).toEqual(['.gitignore', 'leeme.md']);
    });
});

describe('table queries', () => {
    const csv = 'region;producto;monto;fecha\nNorte;A;"1.200,50";2026-01-05\nSur;A;800;2026-01-09\nNorte;B;300;2026-02-01\nSur;B;;2026-02-03\n';
    const sheets = sheetsOf('ventas.csv', csv, false);

    it('reads numbers in every common format', () => {
        expect(parseNumber('1.200,50')).toBe(1200.5);
        expect(parseNumber('1,200.50')).toBe(1200.5);
        expect(parseNumber('12,5')).toBe(12.5);
        expect(parseNumber('1,234,567')).toBe(1234567);
        expect(parseNumber('$ 1.500')).toBe(1500);
        expect(parseNumber('45 %')).toBe(45);
        expect(parseNumber('2026-01-05')).toBeNull();
        expect(parseNumber('abc')).toBeNull();
    });

    it('profiles columns, groups, filters and lists rows', () => {
        const profile = queryTable(sheets, {});
        expect(profile).toContain('4 filas y 4 columnas');
        expect(profile).toMatch(/\| monto \| número \| 3 \| 3 \| mín 300 · máx 1200\.5 · media 766\.83 · suma 2300\.5 \|/);
        expect(profile).toMatch(/\| fecha \| fecha \| 4 \| 4 \| de 2026-01-05 a 2026-02-03 \|/);

        const grouped = queryTable(sheets, { group_by: ['region'], metrics: [{ column: 'monto', op: 'sum' }, { op: 'count' }], sort_by: 'suma de monto' });
        expect(grouped).toContain('| region | suma de monto | filas |');
        expect(grouped.indexOf('| Norte | 1500.5 | 2 |')).toBeLessThan(grouped.indexOf('| Sur | 800 | 2 |'));

        const filtered = queryTable(sheets, { filter: [{ column: 'monto', op: '>', value: '500' }], columns: ['region', 'monto'] });
        expect(filtered).toContain('2 filas (2 de 4 filas tras los filtros)');
        expect(() => queryTable(sheets, { group_by: ['pais'] })).toThrow('Columnas: region, producto, monto, fecha');
    });

    it('queries an Excel sheet by name through the tool', async () => {
        const folder = await saveMedia(await folderZip({ 'ventas.xlsx': await makeXlsx() }), 'tesis.zip', 'application/zip');
        const result = await runProjectTool({ name: 'project_query_table', args: { id: folder.id, path: 'ventas.xlsx', sheet: 'ventas', group_by: ['Región'], metrics: [{ column: 'Monto', op: 'sum' }] } }, [folder.id]);
        expect(result).toContain('| Norte | 220.5 |');
        expect(result).toContain('Otras hojas: Notas');
        expect(await runProjectTool({ name: 'project_query_table', args: { id: folder.id, path: 'ventas.xlsx', sheet: 'Resumen' } }, [folder.id])).toContain('Hojas: Ventas, Notas');
    });
});

describe('upload in parts', () => {
    it('assembles the parts into one folder attachment', async () => {
        const { POST, PUT } = await import('@/app/api/media/upload/route');
        const bytes = await folderZip({ 'leeme.md': '# Hola' });
        const json = (body: object) => new Request('http://localhost/api/media/upload', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
        const started = await POST(json({ action: 'start', name: 'tesis.zip', mimeType: 'application/zip', size: bytes.length }));
        const { uploadId, parts } = await started.json();
        expect(parts).toBe(1);
        expect((await PUT(new Request(`http://localhost/api/media/upload?uploadId=${uploadId}&index=0`, { method: 'PUT', body: new Uint8Array(bytes.subarray(0, 10)) }))).status).toBe(409);
        expect((await PUT(new Request(`http://localhost/api/media/upload?uploadId=${uploadId}&index=0`, { method: 'PUT', body: new Uint8Array(bytes) }))).status).toBe(200);
        const completed = await POST(json({ action: 'complete', uploadId }));
        expect(completed.status).toBe(201);
        expect((await completed.json()).attachment).toMatchObject({ kind: 'project', projectFiles: 1 });
        expect((await POST(json({ action: 'start', name: 'enorme.zip', mimeType: 'application/zip', size: 300 * 1024 * 1024 }))).status).toBe(413);
        expect((await POST(json({ action: 'start', name: 'foto.png', mimeType: 'image/png', size: 25 * 1024 * 1024 }))).status).toBe(413);
    });
});

describe('scanned PDF pages', () => {
    it('marks pages without text and lets a vision model see them as images', async () => {
        const folder = await saveMedia(await folderZip({
            'escaneo.pdf': makePagesPdf([SCAN_PAGE, SCAN_PAGE]),
            'mixto.pdf': makePagesPdf([TEXT_PAGE, SCAN_PAGE, TEXT_PAGE]),
        }), 'tesis.zip', 'application/zip');
        const files = Object.fromEntries(folder.project!.files.map(file => [file.path, file]));
        expect(files['escaneo.pdf'].meta).toMatchObject({ scanned: true, pages: 2, textlessPages: [1, 2] });
        expect(files['mixto.pdf'].meta).toMatchObject({ pages: 3, textlessPages: [2] });
        expect(files['mixto.pdf'].meta?.scanned).toBeUndefined();

        const ids = [folder.id];
        expect(await runProjectTool({ name: 'project_read_file', args: { id: folder.id, path: 'escaneo.pdf' } }, ids)).toContain('Léelo como imagen con view_project_pdf_pages');
        const mixed = await runProjectTool({ name: 'project_read_file', args: { id: folder.id, path: 'mixto.pdf' } }, ids);
        expect(mixed).toMatch(/\[Página 2\]\n\s*\d+\| \[Página sin texto legible/);
        expect(mixed).toContain('Resultados del estudio');

        const activity: ProjectActivity[] = [];
        const viewed = await runViewProjectPdfPagesTool({ name: 'view_project_pdf_pages', args: { id: folder.id, path: 'mixto.pdf', pages: [2, 9] } }, ids, 20 * 1024 * 1024, a => activity.push(a));
        expect(viewed.images).toHaveLength(1);
        expect(viewed.images[0].mimeType).toBe('image/jpeg');
        expect(Buffer.from(viewed.images[0].data, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
        expect(viewed.result).toContain('las páginas 2 de mixto.pdf (de 3)');
        expect(viewed.result).toContain('fuera de rango (el PDF tiene 3): 9');
        expect(activity).toMatchObject([{ action: 'pages', path: 'mixto.pdf', pages: [2] }]);

        const many = await runViewProjectPdfPagesTool({ name: 'view_project_pdf_pages', args: { id: folder.id, path: 'mixto.pdf', pages: [1, 2, 3, 1] } }, ids, 20 * 1024 * 1024);
        expect(many.images).toHaveLength(3);
        const tooSmall = await runViewProjectPdfPagesTool({ name: 'view_project_pdf_pages', args: { id: folder.id, path: 'mixto.pdf', pages: [1] } }, ids, 100);
        expect(tooSmall.result).toMatch(/^Error:.*no cabe en el límite/);
        expect((await runViewProjectPdfPagesTool({ name: 'view_project_pdf_pages', args: { id: folder.id, path: 'nada.pdf', pages: [1] } }, ids, 1e7)).result).toMatch(/^Error: El archivo "nada.pdf" no está/);
    }, 60_000);
});

describe('what the agent read', () => {
    it('merges read ranges per file and counts searches', () => {
        const base = { projectId: 'p1', root: 'tesis', readable: 10 };
        const activity: ProjectActivity[] = [
            { ...base, action: 'read', path: 'a.md', start: 1, end: 100, total: 300 },
            { ...base, action: 'read', path: 'a.md', start: 90, end: 200, total: 300 },
            { ...base, action: 'read', path: 'b.pdf', start: 1, end: 50, total: 50 },
            { ...base, action: 'search', query: 'retención', matches: 4 },
            { ...base, action: 'table', path: 'ventas.csv' },
            { ...base, action: 'pages', path: 'b.pdf', pages: [3, 1] },
            { ...base, action: 'pages', path: 'b.pdf', pages: [1, 2] },
        ];
        const [project] = summarizeProjectActivity(activity);
        expect(project.files.map(f => [f.path, f.covered, f.total])).toEqual([['a.md', 200, 300], ['b.pdf', 50, 50], ['ventas.csv', 0, 0]]);
        expect(project.files[0].ranges).toEqual([[1, 200]]);
        expect(project.searches).toEqual([{ query: 'retención', matches: 4 }]);
        expect(project.files[1].pages).toEqual([1, 2, 3]);
    });
});
