import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import type { DocumentImage } from './documentImagesTool';
import { decodeProjectText, readProjectFile, readProjectManifest } from '@/lib/media/projectArchive';
import { describeProjectFile, projectImageToken } from '@/lib/media/projectOverview';
import type { ProjectFileEntry } from '@/lib/media/types';

/**
 * Tools to explore a code project attached to the chat (a folder zipped by the browser).
 * The agent lists, searches and reads files on demand, as a developer would, instead of
 * receiving the whole project in its prompt.
 */

export const PROJECT_LIST_FILES_TOOL = 'project_list_files';
export const PROJECT_READ_FILE_TOOL = 'project_read_file';
export const PROJECT_SEARCH_TOOL = 'project_search';
export const VIEW_PROJECT_IMAGES_TOOL = 'view_project_images';
export const PROJECT_TOOL_NAMES = new Set([PROJECT_LIST_FILES_TOOL, PROJECT_READ_FILE_TOOL, PROJECT_SEARCH_TOOL, VIEW_PROJECT_IMAGES_TOOL]);

const MAX_LISTED_FILES = 300;
const DEFAULT_READ_LINES = 400;
const MAX_READ_LINES = 1000;
const MAX_READ_CHARS = 60_000;
const MAX_LINE_CHARS = 2_000;
const MAX_SEARCH_MATCHES = 150;
const MAX_MATCHES_PER_FILE = 20;
const MAX_IMAGES_PER_CALL = 4;
const TOKEN = /^__PROJECT_IMAGE_([a-f0-9]{8})_(\d+)__$/;

const idProperty = { type: 'string', description: 'id del proyecto adjunto (aparece en "Proyecto de código …; id=…").' };

export const projectToolDeclarations: ToolDeclaration[] = [
    {
        name: PROJECT_LIST_FILES_TOOL,
        description: 'Lista los archivos de un proyecto de código adjunto al chat, con su número de líneas (o tipo) y, para las imágenes, el token para colocarlas en el documento. '
            + 'Filtra por carpeta (path) y/o por patrón glob (pattern, p. ej. "**/*.py", "src/**/*.{ts,tsx}", "*.md"; sin "/" compara solo el nombre del archivo).',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                path: { type: 'string', description: 'Carpeta relativa a la raíz del proyecto. Opcional; por defecto, todo el proyecto.' },
                pattern: { type: 'string', description: 'Patrón glob. Opcional.' },
            },
            required: ['id'],
        },
    },
    {
        name: PROJECT_READ_FILE_TOOL,
        description: `Lee un archivo de texto o código del proyecto adjunto, con números de línea. Sin rango devuelve las primeras ${DEFAULT_READ_LINES} líneas; para archivos largos pide rangos con start_line/end_line (máximo ${MAX_READ_LINES} líneas por llamada). `
            + 'Lee los archivos necesarios antes de describirlos; puedes llamarla varias veces en el mismo turno.',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                path: { type: 'string', description: 'Ruta del archivo relativa a la raíz del proyecto, tal como la lista project_list_files.' },
                start_line: { type: 'integer', description: 'Primera línea (desde 1). Opcional.' },
                end_line: { type: 'integer', description: 'Última línea, incluida. Opcional.' },
            },
            required: ['id', 'path'],
        },
    },
    {
        name: PROJECT_SEARCH_TOOL,
        description: 'Busca un texto o una expresión regular en los archivos de texto del proyecto adjunto y devuelve ruta:línea con la línea encontrada. '
            + 'Úsala para ubicar definiciones, rutas, usos de una función, configuración, etc. sin leer todo el proyecto.',
        parameters: {
            type: 'object',
            properties: {
                id: idProperty,
                query: { type: 'string', description: 'Texto a buscar (o expresión regular si regex es true).' },
                regex: { type: 'boolean', description: 'Interpretar query como expresión regular de JavaScript. Por defecto false.' },
                case_sensitive: { type: 'boolean', description: 'Distinguir mayúsculas. Por defecto false.' },
                pattern: { type: 'string', description: 'Glob para limitar los archivos (p. ej. "src/**/*.ts"). Opcional.' },
            },
            required: ['id', 'query'],
        },
    },
];

export const viewProjectImagesDeclaration: ToolDeclaration = {
    name: VIEW_PROJECT_IMAGES_TOOL,
    description: `Muestra el contenido visual de imágenes del proyecto adjunto (capturas, logos, diagramas existentes). Máximo ${MAX_IMAGES_PER_CALL} por llamada; llegan en el siguiente mensaje junto con su token para colocarlas en el documento.`,
    parameters: {
        type: 'object',
        properties: {
            id: idProperty,
            paths: { type: 'array', items: { type: 'string' }, description: 'Rutas de las imágenes, tal como las lista project_list_files.' },
        },
        required: ['id', 'paths'],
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

/** The conversation's project the model named, by full id or by a prefix of 8+ characters. */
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

async function listFiles(id: string, args: Record<string, unknown>): Promise<string> {
    const manifest = await readProjectManifest(id);
    const files = manifest.files.filter(fileFilter(args.path, args.pattern));
    if (!files.length) return `Ningún archivo de ${manifest.root} coincide con ese filtro.`;
    const lines = files.slice(0, MAX_LISTED_FILES).map(file => `${file.path} (${describeProjectFile(file)})${file.image ? ` → ${projectImageToken(id, file.image)}` : ''}`);
    const more = files.length > MAX_LISTED_FILES ? `\n… y ${files.length - MAX_LISTED_FILES} archivos más; filtra por carpeta o patrón.` : '';
    return `${files.length} archivo(s) en ${manifest.root}:\n${lines.join('\n')}${more}`;
}

async function readFile(id: string, args: Record<string, unknown>): Promise<string> {
    const path = typeof args.path === 'string' ? args.path : '';
    const { entry, bytes } = await readProjectFile(id, path);
    if (entry.kind === 'image') return `Error: ${entry.path} es una imagen; usa view_project_images para verla o su token ${projectImageToken(id, entry.image!)} para colocarla.`;
    const text = entry.kind === 'text' ? decodeProjectText(bytes) : null;
    if (text === null) return `Error: ${entry.path} es un archivo binario y no se puede leer como texto.`;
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
    const next = end < total ? `\n[Mostradas las líneas ${start}-${end} de ${total}. Para seguir: start_line=${end + 1}.]` : `\n[Fin del archivo: líneas ${start}-${end} de ${total}.]`;
    return `${entry.path}\n${out.join('\n')}${next}`;
}

async function searchFiles(id: string, args: Record<string, unknown>): Promise<string> {
    const query = typeof args.query === 'string' ? args.query : '';
    if (!query.trim()) return 'Error: indica en "query" el texto a buscar.';
    if (query.length > 500) return 'Error: la búsqueda admite hasta 500 caracteres.';
    const flags = args.case_sensitive === true ? '' : 'i';
    let matcher: RegExp;
    try { matcher = new RegExp(args.regex === true ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); }
    catch (error) { return `Error: expresión regular inválida (${(error as Error).message}).`; }
    const manifest = await readProjectManifest(id);
    const files = manifest.files.filter(file => file.kind === 'text').filter(fileFilter(undefined, args.pattern));
    const results: string[] = [];
    let total = 0;
    let filesWithMatches = 0;
    for (const file of files) {
        const text = decodeProjectText((await readProjectFile(id, file.path)).bytes);
        if (!text || !matcher.test(text)) continue;
        filesWithMatches++;
        let inFile = 0;
        text.split('\n').forEach((line, index) => {
            if (!matcher.test(line)) return;
            total++;
            if (inFile++ >= MAX_MATCHES_PER_FILE || results.length >= MAX_SEARCH_MATCHES) return;
            const clean = line.replace(/\r$/, '').trim();
            results.push(`${file.path}:${index + 1}: ${clean.length > 300 ? `${clean.slice(0, 300)}…` : clean}`);
        });
    }
    if (!total) return `Sin coincidencias para "${query}" en ${files.length} archivo(s) de texto.`;
    const omitted = total - results.length;
    return `${total} coincidencia(s) en ${filesWithMatches} archivo(s):\n${results.join('\n')}${omitted ? `\n… ${omitted} coincidencias más no mostradas; acota con pattern o una búsqueda más precisa.` : ''}`;
}

export async function runProjectTool(call: ToolCall, attachmentIds: string[]): Promise<string> {
    const id = resolveProjectId(call.args?.id, attachmentIds);
    if (!id) return 'Error: ese id no corresponde a un proyecto adjunto a esta conversación.';
    try {
        if (call.name === PROJECT_LIST_FILES_TOOL) return await listFiles(id, call.args ?? {});
        if (call.name === PROJECT_READ_FILE_TOOL) return await readFile(id, call.args ?? {});
        if (call.name === PROJECT_SEARCH_TOOL) return await searchFiles(id, call.args ?? {});
        return `Error: herramienta desconocida ${call.name}.`;
    } catch (error) { return errorMessage(error); }
}

export async function runViewProjectImagesTool(call: ToolCall, attachmentIds: string[], maxInputBytes: number): Promise<{ result: string; images: DocumentImage[] }> {
    const id = resolveProjectId(call.args?.id, attachmentIds);
    if (!id) return { result: 'Error: ese id no corresponde a un proyecto adjunto a esta conversación.', images: [] };
    const paths = Array.isArray(call.args?.paths) ? [...new Set(call.args.paths.filter((path): path is string => typeof path === 'string'))] : [];
    if (!paths.length) return { result: 'Error: indica en "paths" al menos una imagen.', images: [] };
    const images: DocumentImage[] = [];
    const attached: string[] = [];
    const skipped: string[] = [];
    let budget = maxInputBytes;
    for (const path of paths) {
        if (images.length >= MAX_IMAGES_PER_CALL) { skipped.push(`${path} supera el máximo de ${MAX_IMAGES_PER_CALL} por llamada`); continue; }
        try {
            const { entry, bytes } = await readProjectFile(id, path);
            if (entry.kind !== 'image') { skipped.push(`${path} no es una imagen PNG, JPEG, GIF o WebP`); continue; }
            if (bytes.length > budget) { skipped.push(`${path} es demasiado grande para enviarla`); continue; }
            budget -= bytes.length;
            images.push({ data: bytes.toString('base64'), mimeType: entry.mimeType! });
            attached.push(`${entry.path} → ${projectImageToken(id, entry.image!)}`);
        } catch (error) { skipped.push((error as Error).message); }
    }
    const lines = [
        attached.length ? `Se adjuntan ${attached.length} imagen(es) en el siguiente mensaje, en este orden: ${attached.join('; ')}.` : 'No se adjuntó ninguna imagen.',
        ...(skipped.length ? [`Omitidas: ${skipped.join('; ')}.`] : []),
    ];
    return { result: attached.length ? lines.join('\n') : `Error: ${lines.join(' ')}`, images };
}

function isImageBlock(block: any): boolean {
    return (block?.type === 'Figure' || block?.type === 'HeaderImage') && typeof block.metadata?.src === 'string';
}

/**
 * Replaces __PROJECT_IMAGE_…__ srcs with the image data. Only images of projects attached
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
            const entry = id ? (await readProjectManifest(id)).files.find(file => file.image === Number(number)) : undefined;
            if (id && entry) src = `data:${entry.mimeType};base64,${(await readProjectFile(id, entry.path)).bytes.toString('base64')}`;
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
