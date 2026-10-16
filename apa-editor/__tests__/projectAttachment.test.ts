import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { saveMedia } from '@/lib/media/store';
import { prepareMediaMessages } from '@/lib/media/messages';
import { projectSkipReason } from '@/lib/media/projectFilter';
import { projectTree } from '@/lib/media/projectOverview';
import { globToRegExp, resolveProjectImageTokens, runProjectTool, runViewProjectImagesTool } from '@/lib/chat-edit/projectTools';

// 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** A folder upload as the browser zips it: every path under the folder name. */
async function projectZip(extra: Record<string, string | Buffer> = {}): Promise<Buffer> {
    const zip = new JSZip();
    const files: Record<string, string | Buffer> = {
        'tienda/README.md': '# Tienda\n\nAPI de pedidos.\n',
        'tienda/package.json': '{ "name": "tienda", "scripts": { "dev": "node src/server.js" } }\n',
        'tienda/src/server.js': "const express = require('express');\nconst app = express();\napp.get('/pedidos', listarPedidos);\napp.listen(3000);\n",
        'tienda/src/pedidos.js': 'function listarPedidos(req, res) {\n  res.json([]);\n}\nmodule.exports = { listarPedidos };\n',
        'tienda/docs/captura.png': PNG,
        'tienda/node_modules/express/index.js': 'module.exports = {};\n',
        'tienda/.env': 'SECRET=1\n',
        'tienda/.env.example': 'SECRET=\n',
        'tienda/data.bin': Buffer.from([0, 1, 2, 3]),
        ...extra,
    };
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    return zip.generateAsync({ type: 'nodebuffer' });
}

let dir = '';
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-project-')); vi.stubEnv('APA_EDITOR_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });

describe('project filter', () => {
    it('leaves out dependencies, build output, binaries and secrets', () => {
        expect(projectSkipReason('node_modules/react/index.js', 10)).toBeTruthy();
        expect(projectSkipReason('apps/web/.next/server.js', 10)).toBeTruthy();
        expect(projectSkipReason('.env', 10)).toBe('credenciales');
        expect(projectSkipReason('config/.env.production', 10)).toBe('credenciales');
        expect(projectSkipReason('certs/server.key', 10)).toBe('credenciales');
        expect(projectSkipReason('package-lock.json', 10)).toBeTruthy();
        expect(projectSkipReason('app.exe', 10)).toBe('binario');
        expect(projectSkipReason('bundle.js', 5 * 1024 * 1024)).toBe('archivo de texto de más de 1 MB');
        expect(projectSkipReason('informe.doc', 10)).toContain('formato antiguo');
        expect(projectSkipReason('tesis/capitulo1.docx', 10)).toBeNull();
        expect(projectSkipReason('datos/ventas.csv', 10 * 1024 * 1024)).toBeNull();
        expect(projectSkipReason('.env.example', 10)).toBeNull();
        expect(projectSkipReason('bin/cli.js', 10)).toBeNull();
        expect(projectSkipReason('docs/logo.png', 1000)).toBeNull();
    });

    it('matches globs like a shell', () => {
        expect(globToRegExp('**/*.js').test('src/server.js')).toBe(true);
        expect(globToRegExp('**/*.js').test('server.js')).toBe(true);
        expect(globToRegExp('src/*.{js,ts}').test('src/a.ts')).toBe(true);
        expect(globToRegExp('src/*.js').test('src/lib/a.js')).toBe(false);
        expect(globToRegExp('a,b.md').test('a,b.md')).toBe(true);
    });
});

describe('code project attached to the chat', () => {
    it('indexes the ZIP, strips the folder name and keeps only readable files', async () => {
        const project = await saveMedia(await projectZip(), 'tienda.zip', 'application/x-zip-compressed');
        expect(project.kind).toBe('project');
        expect(project.project!.root).toBe('tienda');
        const paths = project.project!.files.map(file => file.path);
        expect(paths).toEqual(['.env.example', 'docs/captura.png', 'package.json', 'README.md', 'src/pedidos.js', 'src/server.js']);
        expect(project.project!.omitted).toBe(3);
        expect(project.project!.files.find(file => file.path === 'src/server.js')).toMatchObject({ kind: 'text', lines: 4 });
        expect(project.project!.files.find(file => file.path === 'docs/captura.png')).toMatchObject({ kind: 'image', image: 1, mimeType: 'image/png' });
    });

    it('keeps every path inside the project and rejects ZIPs without code', async () => {
        const zip = new JSZip();
        zip.file('../fuera.txt', 'x');
        zip.file('a/./b/../c.txt', 'y');
        const project = await saveMedia(await zip.generateAsync({ type: 'nodebuffer' }), 'raro.zip', 'application/zip');
        expect(project.project!.files.every(file => !file.path.split('/').includes('..'))).toBe(true);

        const images = new JSZip();
        images.file('logo.png', PNG);
        await expect(saveMedia(await images.generateAsync({ type: 'nodebuffer' }), 'malo.zip', 'application/zip')).rejects.toThrow(/no contiene archivos legibles/);
    });

    it('gives the model the project map and tool instructions, not the ZIP', async () => {
        const project = await saveMedia(await projectZip(), 'tienda.zip', 'application/zip');
        const [message] = await prepareMediaMessages([{ role: 'user', content: 'Documenta el proyecto', attachments: [{ id: project.id, name: project.name, kind: 'project', mimeType: 'application/zip', size: project.size }] }], 'gemini-api', 'gemini-2.5-flash');
        expect(message.attachments).toEqual([]);
        expect(message.content).toContain(`Carpeta "tienda"; id=${project.id}`);
        expect(message.content).toContain('project_read_file');
        expect(message.content).toContain('server.js (4 líneas)');
        expect(message.content).not.toContain('express()');
    });

    it('lists, reads by range and searches the files', async () => {
        const project = await saveMedia(await projectZip(), 'tienda.zip', 'application/zip');
        const ids = [project.id];
        const listed = await runProjectTool({ name: 'project_list_files', args: { id: project.id, pattern: '**/*.js' } }, ids);
        expect(listed).toContain('src/pedidos.js (4 líneas)');
        expect(listed).not.toContain('README');
        const images = await runProjectTool({ name: 'project_list_files', args: { id: project.id.slice(0, 10), path: 'docs' } }, ids);
        expect(images).toContain(`docs/captura.png (imagen 0 KB) → __PROJECT_IMAGE_${project.id.slice(0, 8)}_1__`);

        const read = await runProjectTool({ name: 'project_read_file', args: { id: project.id, path: 'src/server.js', start_line: 2, end_line: 3 } }, ids);
        expect(read).toContain("2| const app = express();");
        expect(read).toContain("3| app.get('/pedidos', listarPedidos);");
        expect(read).not.toContain('require(');
        expect(read).toContain('start_line=4');

        const found = await runProjectTool({ name: 'project_search', args: { id: project.id, query: 'listarpedidos' } }, ids);
        expect(found).toContain('src/server.js:3:');
        expect(found).toContain('src/pedidos.js:1:');
        const regex = await runProjectTool({ name: 'project_search', args: { id: project.id, query: 'app\\.(get|post)\\(', regex: true } }, ids);
        expect(regex).toMatch(/^1 coincidencia/);

        expect(await runProjectTool({ name: 'project_read_file', args: { id: project.id, path: '../.env' } }, ids)).toMatch(/^Error: El archivo/);
        expect(await runProjectTool({ name: 'project_read_file', args: { id: project.id, path: 'node_modules/express/index.js' } }, ids)).toMatch(/^Error/);
        expect(await runProjectTool({ name: 'project_list_files', args: { id: project.id } }, [])).toMatch(/no corresponde a una carpeta adjunta/);
    });

    it('shows project images and places them in the document', async () => {
        const project = await saveMedia(await projectZip(), 'tienda.zip', 'application/zip');
        const viewed = await runViewProjectImagesTool({ name: 'view_project_images', args: { id: project.id, paths: ['docs/captura.png', 'README.md'] } }, [project.id], 20 * 1024 * 1024);
        expect(viewed.images).toEqual([{ data: PNG.toString('base64'), mimeType: 'image/png' }]);
        expect(viewed.result).toContain('README.md no es una imagen');

        const token = `__PROJECT_IMAGE_${project.id.slice(0, 8)}_1__`;
        const blocks = [{ type: 'Figure', metadata: { src: token } }, { type: 'Figure', metadata: { src: `__PROJECT_IMAGE_${project.id.slice(0, 8)}_9__` } }];
        const resolved = await resolveProjectImageTokens(blocks, [project.id]);
        expect(resolved[0].metadata.src).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
        expect(resolved[1].metadata.src).toBe(blocks[1].metadata.src);
        expect((await resolveProjectImageTokens(blocks, []))[0].metadata.src).toBe(token);
    });

    it('shows and places project SVG diagrams drawn as PNG', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect x="20" y="20" width="160" height="60" fill="none" stroke="#000"/><text x="40" y="55">Usuario</text><line x1="180" y1="50" x2="300" y2="50" stroke="#000"/></svg>';
        const project = await saveMedia(await projectZip({ 'tienda/docs/flujo.svg': svg }), 'tienda.zip', 'application/zip');
        const viewed = await runViewProjectImagesTool({ name: 'view_project_images', args: { id: project.id, paths: ['docs/flujo.svg'] } }, [project.id], 20 * 1024 * 1024);
        // Its token follows the folder's one raster image (docs/captura.png is image 1).
        const token = `__PROJECT_IMAGE_${project.id.slice(0, 8)}_2__`;
        expect(viewed.result).toContain(`docs/flujo.svg → ${token}`);
        const listed = await runProjectTool({ name: 'project_list_files', args: { id: project.id, path: 'docs' } }, [project.id]);
        expect(listed).toContain(`docs/flujo.svg (1 línea, imagen SVG) → ${token}`);
        const [placed] = await resolveProjectImageTokens([{ type: 'Figure', metadata: { src: token } }], [project.id]);
        expect(placed.metadata.src).toMatch(/^data:image\/png;base64,/);
        expect(viewed.images).toHaveLength(1);
        expect(viewed.images[0].mimeType).toBe('image/png');
        const png = Buffer.from(viewed.images[0].data, 'base64');
        expect(png.subarray(0, 8).equals(PNG.subarray(0, 8))).toBe(true);
        expect(png.readUInt32BE(16)).toBe(1600);
    });

    it('summarizes large projects by folder', () => {
        const files = Array.from({ length: 300 }, (_, i) => ({ path: `src/modulo${i % 3}/archivo${i}.ts`, size: 10, kind: 'text' as const, lines: 5 }));
        const tree = projectTree({ root: 'grande', omitted: 0, files: [{ path: 'README.md', size: 10, kind: 'text', lines: 3 }, ...files] });
        expect(tree).toContain('README.md (3 líneas)');
        expect(tree).toContain('src/ (300 archivos)');
        expect(tree).toContain('  modulo0/ (100 archivos)');
        expect(tree).not.toContain('archivo1.ts');
    });
});
