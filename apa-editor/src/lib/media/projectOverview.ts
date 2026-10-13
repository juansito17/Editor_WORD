import type { MediaAttachment, ProjectFileEntry, ProjectManifest } from './types';

/** Token a Figure/HeaderImage src uses to place an image of an attached code project. */
export function projectImageToken(projectId: string, number: number): string {
    return `__PROJECT_IMAGE_${projectId.slice(0, 8)}_${number}__`;
}

const TREE_FILE_LIMIT = 250;
const TREE_LINE_LIMIT = 300;

export function describeProjectFile(file: ProjectFileEntry): string {
    if (file.kind === 'text') return `${file.lines} línea${file.lines === 1 ? '' : 's'}`;
    if (file.kind === 'image') return `imagen ${(file.size / 1024).toFixed(0)} KB`;
    return `binario ${(file.size / 1024).toFixed(0)} KB, no legible`;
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

/** What the model learns about an attached project in the conversation: its map, not its contents. */
export function projectAttachmentNote(attachment: MediaAttachment): string {
    const manifest = attachment.project!;
    const text = manifest.files.filter(file => file.kind === 'text').length;
    const images = manifest.files.filter(file => file.kind === 'image').length;
    return `\n[Proyecto de código "${manifest.root}"; id=${attachment.id}; ${manifest.files.length} archivos (${text} de texto${images ? `, ${images} imágenes` : ''})${manifest.omitted ? `; ${manifest.omitted} omitidos al subirlo (dependencias, compilados, binarios, credenciales o archivos demasiado grandes)` : ''}]\n`
        + 'El contenido de los archivos NO está en este mensaje. Explóralo con project_list_files, project_search y project_read_file (id del proyecto) antes de describir, documentar o diagramar el código: empieza por README, manifiestos (package.json, pyproject.toml, pom.xml…) y puntos de entrada, y sigue las importaciones. No inventes archivos, funciones ni comportamientos que no leíste; si no revisaste una parte, dilo.'
        + (images ? ' Para colocar una imagen del proyecto en el documento usa un bloque Figure con metadata.src igual a su token (__PROJECT_IMAGE_…__, lo dan project_list_files y view_project_images); el sistema lo reemplaza por la imagen real.' : '')
        + '\nEstructura:\n' + projectTree(manifest) + '\n';
}
