import type { MediaAttachment, ProjectFileEntry, ProjectManifest } from './types';

/** Token a Figure/HeaderImage src uses to place an image of an attached folder. */
export function projectImageToken(projectId: string, number: number): string {
    return `__PROJECT_IMAGE_${projectId.slice(0, 8)}_${number}__`;
}

/** An SVG is indexed as text (its source is readable) but is also an image the document can show. */
export function isProjectSvg(file: ProjectFileEntry): boolean {
    return file.kind === 'text' && /\.svg$/i.test(file.path);
}

/**
 * Number in the image token of a file the document can show: a raster image's own,
 * or for an SVG one past every raster image, in manifest order (the manifest never changes).
 */
export function projectImageNumber(manifest: ProjectManifest, file: ProjectFileEntry): number | undefined {
    if (file.image) return file.image;
    if (!isProjectSvg(file)) return undefined;
    const rasters = manifest.files.reduce((max, entry) => Math.max(max, entry.image ?? 0), 0);
    return rasters + manifest.files.filter(isProjectSvg).findIndex(entry => entry.path === file.path) + 1;
}

const TREE_FILE_LIMIT = 250;
const TREE_LINE_LIMIT = 300;

const FORMAT_NAMES: Record<string, string> = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };

export function describeProjectFile(file: ProjectFileEntry): string {
    const secrets = file.secrets ? ', con credenciales ocultas' : '';
    if (file.kind === 'text') return `${file.lines} línea${file.lines === 1 ? '' : 's'}${file.table ? ', tabla' : ''}${secrets}`;
    if (file.kind === 'image') return `imagen ${(file.size / 1024).toFixed(0)} KB`;
    if (file.kind === 'document') {
        const meta = file.meta ?? {};
        const extent = meta.pages ? `${meta.pages} págs.` : meta.slides ? `${meta.slides} diapositivas` : meta.sheets ? `${meta.sheets.length} hoja${meta.sheets.length === 1 ? '' : 's'}: ${meta.sheets.map(sheet => `${sheet.name} ${sheet.rows}×${sheet.columns}`).join(', ')}` : '';
        const textless = !meta.scanned && meta.textlessPages?.length ? `, páginas sin texto: ${meta.textlessPages.slice(0, 12).join(', ')}${meta.textlessPages.length > 12 ? '…' : ''}` : '';
        return `${FORMAT_NAMES[file.format ?? ''] ?? 'documento'}${extent ? `, ${extent}` : ''}${meta.scanned ? ', escaneado: léelo con view_project_pdf_pages' : `, ${file.lines} líneas de texto${textless}`}${file.table ? ', tabla' : ''}${secrets}`;
    }
    return `${file.error ?? `binario ${(file.size / 1024).toFixed(0)} KB, no legible`}`;
}

/**
 * Indented tree of the project. Small projects list every file; larger ones list folders
 * with their file counts and only the files near the root, which usually describe the project.
 */
export function projectTree(manifest: ProjectManifest): string {
    const full = manifest.files.length <= TREE_FILE_LIMIT;
    const lines: string[] = [];
    const counts = new Map<string, number>();
    for (const file of manifest.files) {
        const parts = file.path.split('/');
        for (let depth = 1; depth < parts.length; depth++) {
            const folder = parts.slice(0, depth).join('/');
            counts.set(folder, (counts.get(folder) ?? 0) + 1);
        }
    }
    const shown = new Set<string>();
    for (const file of manifest.files) {
        const parts = file.path.split('/');
        for (let depth = 1; depth < parts.length; depth++) {
            const folder = parts.slice(0, depth).join('/');
            if (shown.has(folder)) continue;
            if (!full && depth > 3) break;
            shown.add(folder);
            lines.push(`${'  '.repeat(depth - 1)}${parts[depth - 1]}/${full ? '' : ` (${counts.get(folder)} archivos)`}`);
        }
        if (full || parts.length <= 2) lines.push(`${'  '.repeat(parts.length - 1)}${parts[parts.length - 1]} (${describeProjectFile(file)})`);
    }
    if (lines.length > TREE_LINE_LIMIT) return `${lines.slice(0, TREE_LINE_LIMIT).join('\n')}\n… (${lines.length - TREE_LINE_LIMIT} líneas más; usa project_list_files)`;
    return lines.join('\n');
}

/** What the model learns about an attached folder in the conversation: its map, not its contents. */
export function projectAttachmentNote(attachment: MediaAttachment): string {
    const manifest = attachment.project!;
    const count = (kind: ProjectFileEntry['kind']) => manifest.files.filter(file => file.kind === kind).length;
    const documents = count('document');
    const images = count('image') + manifest.files.filter(isProjectSvg).length;
    const tables = manifest.files.filter(file => file.table).length;
    const papers = manifest.files.filter(file => file.format === 'pdf').length;
    const scans = manifest.files.filter(file => file.meta?.scanned || file.meta?.textlessPages?.length).length;
    const parts = [`${count('text')} de texto o código`, documents ? `${documents} documentos (PDF, Word, Excel o PowerPoint)` : '', tables ? `${tables} tablas` : '', images ? `${images} imágenes` : ''].filter(Boolean);
    return `\n[Carpeta "${manifest.root}"; id=${attachment.id}; ${manifest.files.length} archivos: ${parts.join(', ')}${manifest.omitted ? `; ${manifest.omitted} omitidos al subirla (dependencias, compilados, binarios, credenciales, .gitignore o archivos demasiado grandes)` : ''}]\n`
        + 'El contenido de los archivos NO está en este mensaje. Explóralo con project_list_files, project_search y project_read_file (id de la carpeta) antes de describir, resumir, documentar o diagramar: '
        + 'si es código, empieza por README, manifiestos (package.json, pyproject.toml, pom.xml…) y puntos de entrada y sigue las importaciones; si son documentos, lee los índices, introducciones y conclusiones y busca los temas con project_search. '
        + 'No inventes contenido que no leíste; si no revisaste una parte, dilo. Cita los PDF con su página ([Página N]).'
        + (tables ? ' Para datos (CSV, Excel) usa project_query_table: describe columnas, filtra y agrega con cifras exactas para tablas y gráficas.' : '')
        + (papers ? ' Para armar referencias de los documentos usa project_references y verifica cada una (resolve_doi o la primera página) antes de escribirla en el estilo activo.' : '')
        + (scans ? ` ${scans} PDF tienen páginas escaneadas o sin texto: léelas como imagen con view_project_pdf_pages (si el modelo admite imágenes); no supongas su contenido.` : '')
        + (images ? ' Para colocar una imagen de la carpeta en el documento usa un bloque Figure con metadata.src igual a su token (__PROJECT_IMAGE_…__, lo dan project_list_files y view_project_images); el sistema lo reemplaza por la imagen real.' : '')
        + '\nEstructura:\n' + projectTree(manifest) + '\n';
}
