import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import type { DocumentImage } from './documentImagesTool';
import { readProjectFile, readProjectManifest, readProjectText } from '@/lib/media/projectArchive';
import { describeProjectFile, isProjectSvg, projectImageNumber, projectImageToken } from '@/lib/media/projectOverview';
import { redactSecrets } from '@/lib/media/projectSecrets';
import type { ProjectActivity, ProjectFileEntry, ProjectManifest } from '@/lib/media/types';
import { queryTable, sheetsOf } from './projectTables';

/**
 * Tools to explore a folder attached to the chat (code, documents, data). The agent lists,
 * searches and reads files on demand instead of receiving the whole folder in its prompt.
 * PDF, Word, Excel and PowerPoint are read through the text extracted on upload, and
 * credentials detected in any file are hidden before the text reaches the model.
 */

export const PROJECT_LIST_FILES_TOOL = 'project_list_files';
export const PROJECT_READ_FILE_TOOL = 'project_read_file';
export const PROJECT_SEARCH_TOOL = 'project_search';
export const PROJECT_QUERY_TABLE_TOOL = 'project_query_table';
export const PROJECT_REFERENCES_TOOL = 'project_references';
export const VIEW_PROJECT_IMAGES_TOOL = 'view_project_images';
export const VIEW_PROJECT_PDF_PAGES_TOOL = 'view_project_pdf_pages';
export const PROJECT_TOOL_NAMES = new Set([PROJECT_LIST_FILES_TOOL, PROJECT_READ_FILE_TOOL, PROJECT_SEARCH_TOOL, PROJECT_QUERY_TABLE_TOOL, PROJECT_REFERENCES_TOOL]);

const MAX_LISTED_FILES = 300;
const DEFAULT_READ_LINES = 400;
const MAX_READ_LINES = 1000;
/** Below the project_read_file limit in toolResultGuards, so a read ends on a line and says where to continue. */
const MAX_READ_CHARS = 18_000;
const MAX_LINE_CHARS = 2_000;
const MAX_SEARCH_MATCHES = 150;
const MAX_MATCHES_PER_FILE = 20;
const MAX_IMAGES_PER_CALL = 4;
const MAX_PDF_PAGES_PER_CALL = 4;
/** Width an SVG is drawn at for the model: wide enough to read a diagram's labels. */
const SVG_IMAGE_WIDTH = 1600;
const TOKEN = /^__PROJECT_IMAGE_([a-f0-9]{8})_(\d+)__$/;

const idProperty = { type: 'string', description: 'id de la carpeta adjunta (aparece en "Carpeta …; id=…").' };

export const projectToolDeclarations: ToolDeclaration[] = [
    {
        name: PROJECT_LIST_FILES_TOOL,
        description: 'Lista los archivos de una carpeta adjunta al chat: líneas de texto, páginas de los PDF, hojas de Excel, diapositivas, si es una tabla consultable y, para las imágenes, el token para colocarlas en el documento. '
            + 'Filtra por carpeta (path) y/o por patrón glob (pattern, p. ej. "**/*.pdf", "src/**/*.{ts,tsx}", "*.md"; sin "/" compara solo el nombre del archivo).',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                path: { type: 'string', description: 'Subcarpeta relativa a la raíz. Opcional; por defecto, toda la carpeta.' },
                pattern: { type: 'string', description: 'Patrón glob. Opcional.' },
            },
            required: ['id'],
        },
    },
    {
        name: PROJECT_READ_FILE_TOOL,
        description: `Lee un archivo de la carpeta adjunta con números de línea: código, texto, CSV, y el texto extraído de PDF ([Página N]), Word (Markdown), Excel (una sección CSV por hoja) y PowerPoint (una sección por diapositiva). `
            + `Sin rango devuelve las primeras ${DEFAULT_READ_LINES} líneas; para archivos largos pide rangos con start_line/end_line (máximo ${MAX_READ_LINES} líneas por llamada). Puedes llamarla varias veces en el mismo turno. Las credenciales detectadas aparecen como [credencial oculta].`,
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                path: { type: 'string', description: 'Ruta del archivo relativa a la raíz, tal como la lista project_list_files.' },
                start_line: { type: 'integer', description: 'Primera línea (desde 1). Opcional.' },
                end_line: { type: 'integer', description: 'Última línea, incluida. Opcional.' },
            },
            required: ['id', 'path'],
        },
    },
    {
        name: PROJECT_SEARCH_TOOL,
        description: 'Busca un texto o una expresión regular en todos los archivos legibles de la carpeta (también dentro de PDF, Word, Excel y PowerPoint) y devuelve ruta:línea con la línea encontrada. '
            + 'Úsala para ubicar un tema, una definición, un dato o un término sin leer todo.',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                query: { type: 'string', description: 'Texto a buscar (o expresión regular si regex es true).' },
                regex: { type: 'boolean', description: 'Interpretar query como expresión regular de JavaScript. Por defecto false.' },
                case_sensitive: { type: 'boolean', description: 'Distinguir mayúsculas. Por defecto false.' },
                pattern: { type: 'string', description: 'Glob para limitar los archivos (p. ej. "**/*.pdf"). Opcional.' },
            },
            required: ['id', 'query'],
        },
    },
    {
        name: PROJECT_QUERY_TABLE_TOOL,
        description: 'Consulta una tabla de la carpeta (CSV, TSV u hoja de Excel) sin leer todas sus filas. Sin más argumentos describe cada columna (tipo, valores, mínimo, máximo, media, suma) y muestra las primeras filas. '
            + 'Con group_by y metrics agrega (p. ej. ventas por región); con filter filtra; con columns lista filas. Usa sus resultados exactos para tablas (bloque Table) y gráficas (chart-request); no inventes ni redondees cifras que no salieron de aquí.',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                path: { type: 'string', description: 'Ruta del CSV, TSV o Excel.' },
                sheet: { type: 'string', description: 'Hoja de Excel. Opcional; por defecto, la primera.' },
                filter: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, op: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'contains', 'not_contains'] }, value: { type: 'string' } } }, description: 'Condiciones que deben cumplir las filas. Opcional.' },
                group_by: { type: 'array', items: { type: 'string' }, description: 'Columnas por las que agrupar. Opcional.' },
                metrics: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, op: { type: 'string', enum: ['count', 'sum', 'mean', 'min', 'max', 'median', 'distinct'] } } }, description: 'Cálculos por grupo (o sobre toda la tabla si no hay group_by). Opcional.' },
                columns: { type: 'array', items: { type: 'string' }, description: 'Columnas a mostrar al listar filas. Opcional.' },
                sort_by: { type: 'string', description: 'Columna del resultado por la que ordenar. Opcional.' },
                descending: { type: 'boolean', description: 'Orden descendente (por defecto true al agrupar).' },
                limit: { type: 'integer', description: 'Filas o grupos a devolver (por defecto 30, máximo 200).' },
            },
            required: ['id', 'path'],
        },
    },
    {
        name: PROJECT_REFERENCES_TOOL,
        description: 'Lista los documentos de la carpeta (PDF, Word, PowerPoint) con los datos bibliográficos detectados: título, autores, año, DOI, arXiv o ISBN. Son pistas: verifica con resolve_doi cuando hay DOI, o lee la primera página o busca el título en la web si no lo hay, antes de escribir la referencia en el estilo activo. Nunca completes autores, año ni revista de memoria.',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                pattern: { type: 'string', description: 'Glob para limitar los documentos (p. ej. "articulos/**"). Opcional.' },
            },
            required: ['id'],
        },
    },
];

export const viewProjectImagesDeclaration: ToolDeclaration = {
    name: VIEW_PROJECT_IMAGES_TOOL,
    description: `Muestra el contenido visual de imágenes de la carpeta adjunta (capturas, fotos, logos, diagramas existentes). Máximo ${MAX_IMAGES_PER_CALL} por llamada; llegan en el siguiente mensaje junto con su token para colocarlas en el documento. Los SVG se muestran y se colocan convertidos a PNG.`,
    parameters: {
        type: 'object',
        properties: {
            id: idProperty,
            paths: { type: 'array', items: { type: 'string' }, description: 'Rutas de las imágenes, tal como las lista project_list_files.' },
        },
        required: ['id', 'paths'],
    },
};

export const viewProjectPdfPagesDeclaration: ToolDeclaration = {
    name: VIEW_PROJECT_PDF_PAGES_TOOL,
    description: `Muestra páginas de un PDF de la carpeta como imágenes, para leer lo que no tiene texto: PDF escaneados o fotografiados, páginas marcadas como "sin texto legible", y también gráficas, tablas complejas, fórmulas o figuras de cualquier PDF. `
        + `Máximo ${MAX_PDF_PAGES_PER_CALL} páginas por llamada; llegan en el siguiente mensaje. Transcribe o resume solo lo que se ve; si algo es ilegible, dilo en vez de completarlo.`,
    parameters: {
        type: 'object',
        properties: {
            id: idProperty,
            path: { type: 'string', description: 'Ruta del PDF, tal como la lista project_list_files.' },
            pages: { type: 'array', items: { type: 'integer' }, description: 'Números de página (desde 1).' },
        },
        required: ['id', 'path', 'pages'],
    },
};

/** Glob → RegExp: `**` crosses folders, `*` and `?` stay within one, `{a,b}` alternates. */
export function globToRegExp(glob: string): RegExp {
    let source = '';
    let braces = 0;
    for (let i = 0; i < glob.length; i++) {
        const char = glob[i];
        if (char === '*' && glob[i + 1] === '*') {
            const slash = glob[i + 2] === '/';
            source += slash ? '(?:.*/)?' : '.*';
            i += slash ? 2 : 1;
        } else if (char === '*') source += '[^/]*';
        else if (char === '?') source += '[^/]';
        else if (char === '{') { braces++; source += '(?:'; }
        else if (char === '}' && braces) { braces--; source += ')'; }
        else if (char === ',' && braces) source += '|';
        else source += char.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
    }
    // An unclosed brace makes the pattern a literal name.
    if (braces) return new RegExp(`^${glob.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    return new RegExp(`^${source}$`, 'i');
}

function fileFilter(path: unknown, pattern: unknown): (file: ProjectFileEntry) => boolean {
    const folder = typeof path === 'string' ? path.replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '') : '';
    const glob = typeof pattern === 'string' && pattern.trim() ? globToRegExp(pattern.trim()) : null;
    const byName = typeof pattern === 'string' && !pattern.includes('/');
    return file => (!folder || file.path === folder || file.path.startsWith(`${folder}/`))
        && (!glob || glob.test(byName ? file.path.slice(file.path.lastIndexOf('/') + 1) : file.path));
}

/** The conversation's folder the model named, by full id or by a prefix of 8+ characters. */
export function resolveProjectId(value: unknown, attachmentIds: string[]): string | null {
    const id = typeof value === 'string' ? value.trim() : '';
    if (!id) return null;
    if (attachmentIds.includes(id)) return id;
    const matches = [...new Set(attachmentIds.filter(candidate => id.length >= 8 && candidate.startsWith(id)))];
    return matches.length === 1 ? matches[0] : null;
}

function errorMessage(error: unknown): string {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

const isReadable = (file: ProjectFileEntry) => file.kind === 'text' || file.kind === 'document';

type Report = (activity: Omit<ProjectActivity, 'projectId' | 'root' | 'readable'>) => void;

async function listFiles(id: string, manifest: ProjectManifest, args: Record<string, unknown>, report: Report): Promise<string> {
    const files = manifest.files.filter(fileFilter(args.path, args.pattern));
    report({ action: 'list', query: [args.path, args.pattern].filter(value => typeof value === 'string' && value).join(' ') || undefined, matches: files.length });
    if (!files.length) return `Ningún archivo de ${manifest.root} coincide con ese filtro.`;
    const lines = files.slice(0, MAX_LISTED_FILES).map(file => {
        const image = projectImageNumber(manifest, file);
        return `${file.path} (${describeProjectFile(file)}${isProjectSvg(file) ? ', imagen SVG' : ''})${image ? ` → ${projectImageToken(id, image)}` : ''}`;
    });
    const more = files.length > MAX_LISTED_FILES ? `\n… y ${files.length - MAX_LISTED_FILES} archivos más; filtra por carpeta o patrón.` : '';
    return `${files.length} archivo(s) en ${manifest.root}:\n${lines.join('\n')}${more}`;
}

/** Text the model may see: documents through their extracted text, credentials hidden. */
async function visibleText(id: string, path: string): Promise<{ entry: ProjectFileEntry; text: string | null; hidden: number }> {
    const { entry, text } = await readProjectText(id, path);
    if (text === null) return { entry, text, hidden: 0 };
    const redacted = entry.secrets ? redactSecrets(text) : { text, count: 0 };
    return { entry, text: redacted.text, hidden: redacted.count };
}

async function readFile(id: string, args: Record<string, unknown>, report: Report): Promise<string> {
    const path = typeof args.path === 'string' ? args.path : '';
    const { entry, text, hidden } = await visibleText(id, path);
    if (entry.kind === 'image') return `Error: ${entry.path} es una imagen; usa view_project_images para verla o su token ${projectImageToken(id, entry.image!)} para colocarla.`;
    if (entry.error) return `Error: ${entry.error}`;
    if (text === null) return `Error: ${entry.path} es un archivo binario y no se puede leer como texto.`;
    if (entry.meta?.scanned) {
        return `${entry.path} es un PDF escaneado de ${entry.meta.pages} página(s), sin texto extraíble. Léelo como imagen con view_project_pdf_pages (hasta ${MAX_PDF_PAGES_PER_CALL} páginas por llamada). `
            + 'Si no puedes ver imágenes con el modelo actual, díselo al usuario y sugiérele un modelo con visión.';
    }
    const lines = text.split('\n');
    if (text.endsWith('\n')) lines.pop();
    const total = lines.length;
    if (!total) return `${entry.path} está vacío.`;
    const start = Math.min(Math.max(1, Math.trunc(Number(args.start_line)) || 1), total);
    const requestedEnd = Math.trunc(Number(args.end_line)) || start + DEFAULT_READ_LINES - 1;
    let end = Math.min(total, Math.max(start, requestedEnd), start + MAX_READ_LINES - 1);
    const width = String(end).length;
    const out: string[] = [];
    let chars = 0;
    for (let n = start; n <= end; n++) {
        let line = lines[n - 1].replace(/\r$/, '');
        if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS)} …[línea recortada, ${line.length} caracteres]`;
        if (chars + line.length > MAX_READ_CHARS && out.length) { end = n - 1; break; }
        chars += line.length + width + 3;
        out.push(`${String(n).padStart(width)}| ${line}`);
    }
    report({ action: 'read', path: entry.path, start, end, total });
    const source = entry.kind === 'document' ? ` (texto extraído del ${entry.format?.toUpperCase()})` : '';
    const next = end < total ? `\n[Mostradas las líneas ${start}-${end} de ${total}. Para seguir: start_line=${end + 1}.]` : `\n[Fin del archivo: líneas ${start}-${end} de ${total}.]`;
    const secrets = hidden ? `\n[Se ocultaron ${hidden} credencial(es) detectada(s) en este archivo; no intentes deducirlas.]` : '';
    return `${entry.path}${source}\n${out.join('\n')}${next}${secrets}`;
}

async function searchFiles(id: string, manifest: ProjectManifest, args: Record<string, unknown>, report: Report): Promise<string> {
    const query = typeof args.query === 'string' ? args.query : '';
    if (!query.trim()) return 'Error: indica en "query" el texto a buscar.';
    if (query.length > 500) return 'Error: la búsqueda admite hasta 500 caracteres.';
    const flags = args.case_sensitive === true ? '' : 'i';
    let matcher: RegExp;
    try { matcher = new RegExp(args.regex === true ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); }
    catch (error) { return `Error: expresión regular inválida (${(error as Error).message}).`; }
    const files = manifest.files.filter(isReadable).filter(fileFilter(undefined, args.pattern));
    const results: string[] = [];
    let total = 0;
    let filesWithMatches = 0;
    for (const file of files) {
        const { text } = await visibleText(id, file.path);
        if (!text || !matcher.test(text)) continue;
        filesWithMatches++;
        let inFile = 0;
        // Page of each line, so a match in a PDF can be cited.
        let page = '';
        text.split('\n').forEach((line, index) => {
            const marker = /^\[Página (\d+)\]$/.exec(line.trim());
            if (marker) page = marker[1];
            if (!matcher.test(line)) return;
            total++;
            if (inFile++ >= MAX_MATCHES_PER_FILE || results.length >= MAX_SEARCH_MATCHES) return;
            const clean = line.replace(/\r$/, '').trim();
            results.push(`${file.path}:${index + 1}${file.format === 'pdf' && page ? ` (p. ${page})` : ''}: ${clean.length > 300 ? `${clean.slice(0, 300)}…` : clean}`);
        });
    }
    report({ action: 'search', query, matches: total });
    if (!total) return `Sin coincidencias para "${query}" en ${files.length} archivo(s) legibles.`;
    const omitted = total - results.length;
    return `${total} coincidencia(s) en ${filesWithMatches} archivo(s):\n${results.join('\n')}${omitted ? `\n… ${omitted} coincidencias más no mostradas; acota con pattern o una búsqueda más precisa.` : ''}`;
}

async function queryFileTable(id: string, args: Record<string, unknown>, report: Report): Promise<string> {
    const path = typeof args.path === 'string' ? args.path : '';
    const { entry, text } = await visibleText(id, path);
    if (!entry.table || text === null) return `Error: ${entry.path} no es una tabla (CSV, TSV o Excel con datos).`;
    report({ action: 'table', path: entry.path });
    return queryTable(sheetsOf(entry.path, text, entry.format === 'xlsx'), args);
}

function listReferences(manifest: ProjectManifest, args: Record<string, unknown>, report: Report): string {
    const documents = manifest.files.filter(file => file.kind === 'document' && file.format !== 'xlsx').filter(fileFilter(undefined, args.pattern));
    report({ action: 'references', matches: documents.length });
    if (!documents.length) return 'La carpeta no tiene PDF, Word ni PowerPoint.';
    const lines = documents.map(file => {
        const meta = file.meta ?? {};
        const fields = [
            meta.title ? `título: ${meta.title}` : 'título: no detectado',
            meta.authors?.length ? `autores: ${meta.authors.join('; ')}` : '',
            meta.year ? `año: ${meta.year}${meta.yearSource === 'metadatos' ? ' (fecha del archivo, no necesariamente de publicación)' : ''}` : '',
            meta.doi ? `DOI: ${meta.doi}` : '',
            meta.arxiv ? `arXiv: ${meta.arxiv}` : '',
            meta.isbn ? `ISBN: ${meta.isbn}` : '',
            meta.pages ? `${meta.pages} páginas` : '',
            meta.scanned ? 'PDF escaneado sin texto' : '',
        ].filter(Boolean);
        return `- ${file.path}: ${fields.join(' · ')}`;
    });
    const withDoi = documents.filter(file => file.meta?.doi).length;
    return `${documents.length} documento(s); ${withDoi} con DOI detectado. Datos detectados automáticamente (verifícalos):\n${lines.join('\n')}`;
}

export async function runProjectTool(call: ToolCall, attachmentIds: string[], onActivity?: (activity: ProjectActivity) => void): Promise<string> {
    const id = resolveProjectId(call.args?.id, attachmentIds);
    if (!id) return 'Error: ese id no corresponde a una carpeta adjunta a esta conversación.';
    try {
        const manifest = await readProjectManifest(id);
        const readable = manifest.files.filter(isReadable).length;
        const report: Report = activity => onActivity?.({ projectId: id, root: manifest.root, readable, ...activity });
        const args = call.args ?? {};
        if (call.name === PROJECT_LIST_FILES_TOOL) return await listFiles(id, manifest, args, report);
        if (call.name === PROJECT_READ_FILE_TOOL) return await readFile(id, args, report);
        if (call.name === PROJECT_SEARCH_TOOL) return await searchFiles(id, manifest, args, report);
        if (call.name === PROJECT_QUERY_TABLE_TOOL) return await queryFileTable(id, args, report);
        if (call.name === PROJECT_REFERENCES_TOOL) return listReferences(manifest, args, report);
        return `Error: herramienta desconocida ${call.name}.`;
    } catch (error) { return errorMessage(error); }
}

/** An SVG drawn as PNG on white, scaled to SVG_IMAGE_WIDTH (never past 4× its own size). */
export async function rasterizeSvg(svg: Buffer): Promise<Buffer> {
    const { default: sharp } = await import('sharp');
    let width: number | undefined;
    try { width = (await sharp(svg).metadata()).width; }
    catch { throw new Error('el SVG no es válido o no se pudo dibujar'); }
    const density = Math.min(288, Math.max(72, Math.round(72 * SVG_IMAGE_WIDTH / (width || SVG_IMAGE_WIDTH))));
    return sharp(svg, { density })
        .resize({ width: SVG_IMAGE_WIDTH, withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .png()
        .toBuffer();
}

export async function runViewProjectImagesTool(call: ToolCall, attachmentIds: string[], maxInputBytes: number, onActivity?: (activity: ProjectActivity) => void): Promise<{ result: string; images: DocumentImage[] }> {
    const id = resolveProjectId(call.args?.id, attachmentIds);
    if (!id) return { result: 'Error: ese id no corresponde a una carpeta adjunta a esta conversación.', images: [] };
    const paths = Array.isArray(call.args?.paths) ? [...new Set(call.args.paths.filter((path): path is string => typeof path === 'string'))] : [];
    if (!paths.length) return { result: 'Error: indica en "paths" al menos una imagen.', images: [] };
    let manifest: ProjectManifest;
    try { manifest = await readProjectManifest(id); }
    catch (error) { return { result: errorMessage(error), images: [] }; }
    const images: DocumentImage[] = [];
    const attached: string[] = [];
    const skipped: string[] = [];
    let budget = maxInputBytes;
    for (const path of paths) {
        if (images.length >= MAX_IMAGES_PER_CALL) { skipped.push(`${path} supera el máximo de ${MAX_IMAGES_PER_CALL} por llamada`); continue; }
        try {
            const { entry, bytes } = await readProjectFile(id, path);
            if (entry.kind !== 'image' && !isProjectSvg(entry)) { skipped.push(`${path} no es una imagen PNG, JPEG, GIF, WebP o SVG`); continue; }
            // Models take raster images only; an SVG is sent drawn as PNG.
            const image = entry.kind === 'image' ? bytes : await rasterizeSvg(bytes);
            if (image.length > budget) { skipped.push(`${path} es demasiado grande para enviarla`); continue; }
            budget -= image.length;
            images.push({ data: image.toString('base64'), mimeType: entry.kind === 'image' ? entry.mimeType! : 'image/png' });
            attached.push(`${entry.path} → ${projectImageToken(id, projectImageNumber(manifest, entry)!)}`);
        } catch (error) { skipped.push((error as Error).message); }
    }
    if (attached.length && onActivity) {
        onActivity({ projectId: id, root: manifest.root, readable: manifest.files.filter(isReadable).length, action: 'images', paths: attached.map(line => line.split(' → ')[0]) });
    }
    const lines = [
        attached.length ? `Se adjuntan ${attached.length} imagen(es) en el siguiente mensaje, en este orden: ${attached.join('; ')}.` : 'No se adjuntó ninguna imagen.',
        ...(skipped.length ? [`Omitidas: ${skipped.join('; ')}.`] : []),
    ];
    return { result: attached.length ? lines.join('\n') : `Error: ${lines.join(' ')}`, images };
}

export async function runViewProjectPdfPagesTool(call: ToolCall, attachmentIds: string[], maxInputBytes: number, onActivity?: (activity: ProjectActivity) => void): Promise<{ result: string; images: DocumentImage[] }> {
    const id = resolveProjectId(call.args?.id, attachmentIds);
    if (!id) return { result: 'Error: ese id no corresponde a una carpeta adjunta a esta conversación.', images: [] };
    const requested = Array.isArray(call.args?.pages) ? [...new Set(call.args.pages.map(Number).filter(Number.isInteger))] as number[] : [];
    if (!requested.length) return { result: 'Error: indica en "pages" al menos un número de página.', images: [] };
    try {
        const { entry, bytes } = await readProjectFile(id, typeof call.args?.path === 'string' ? call.args.path : '');
        if (entry.format !== 'pdf') return { result: `Error: ${entry.path} no es un PDF. Para imágenes usa view_project_images.`, images: [] };
        const total = entry.meta?.pages ?? 0;
        const valid = requested.filter(page => page >= 1 && (!total || page <= total));
        const pages = valid.slice(0, MAX_PDF_PAGES_PER_CALL);
        const notes = [
            ...(valid.length < requested.length ? [`páginas fuera de rango (el PDF tiene ${total}): ${requested.filter(page => !valid.includes(page)).join(', ')}`] : []),
            ...(valid.length > pages.length ? [`solo se envían ${MAX_PDF_PAGES_PER_CALL} por llamada; pide después: ${valid.slice(MAX_PDF_PAGES_PER_CALL).join(', ')}`] : []),
        ];
        if (!pages.length) return { result: `Error: ${notes.join('; ')}.`, images: [] };
        const { renderPdfPages } = await import('@/lib/media/projectDocuments');
        const images: DocumentImage[] = [];
        const sent: number[] = [];
        let budget = maxInputBytes;
        for (const { page, jpeg } of await renderPdfPages(bytes, pages)) {
            if (jpeg.length > budget) { notes.push(`la página ${page} no cabe en el límite de entrada del modelo`); continue; }
            budget -= jpeg.length;
            images.push({ data: jpeg.toString('base64'), mimeType: 'image/jpeg' });
            sent.push(page);
        }
        if (sent.length && onActivity) {
            const manifest = await readProjectManifest(id);
            onActivity({ projectId: id, root: manifest.root, readable: manifest.files.filter(isReadable).length, action: 'pages', path: entry.path, pages: sent });
        }
        const lines = [
            sent.length ? `Se adjuntan en el siguiente mensaje las páginas ${sent.join(', ')} de ${entry.path}${total ? ` (de ${total})` : ''}, en ese orden. Cita la página de lo que transcribas.` : 'No se adjuntó ninguna página.',
            ...(notes.length ? [`Avisos: ${notes.join('; ')}.`] : []),
        ];
        return { result: sent.length ? lines.join('\n') : `Error: ${lines.join(' ')}`, images };
    } catch (error) {
        return { result: errorMessage(error), images: [] };
    }
}

function isImageBlock(block: any): boolean {
    return (block?.type === 'Figure' || block?.type === 'HeaderImage') && typeof block.metadata?.src === 'string';
}

/**
 * Replaces __PROJECT_IMAGE_…__ srcs with the image data. Only images of folders attached
 * to this conversation resolve; an unknown token is left as is.
 */
export async function resolveProjectImageTokens(blocks: any[], attachmentIds: string[]): Promise<any[]> {
    if (!blocks.some(block => isImageBlock(block) && TOKEN.test(block.metadata.src))) return blocks;
    const cache = new Map<string, string | null>();
    const resolve = async (token: string): Promise<string | null> => {
        if (cache.has(token)) return cache.get(token)!;
        const [, prefix, number] = TOKEN.exec(token)!;
        const id = resolveProjectId(prefix, attachmentIds);
        let src: string | null = null;
        try {
            const manifest = id ? await readProjectManifest(id) : undefined;
            const entry = manifest?.files.find(file => projectImageNumber(manifest, file) === Number(number));
            if (id && entry) {
                const { bytes } = await readProjectFile(id, entry.path);
                // An SVG goes in drawn as PNG, like any image the document already holds.
                src = entry.kind === 'image'
                    ? `data:${entry.mimeType};base64,${bytes.toString('base64')}`
                    : `data:image/png;base64,${(await rasterizeSvg(bytes)).toString('base64')}`;
            }
        } catch { src = null; }
        cache.set(token, src);
        return src;
    };
    return Promise.all(blocks.map(async block => {
        if (!isImageBlock(block) || !TOKEN.test(block.metadata.src)) return block;
        const src = await resolve(block.metadata.src);
        return src ? { ...block, metadata: { ...block.metadata, src } } : block;
    }));
}
