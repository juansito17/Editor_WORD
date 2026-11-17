import { MAX_PROJECT_FILES, MAX_PROJECT_ZIP_BYTES, fileExtension, isCompressedFormat, projectDocumentFormat, projectImageMimeType, projectSkipReason } from './projectFilter';
import { createIgnoreMatcher } from './projectIgnore';
import { findSecrets } from './projectSecrets';

/**
 * A folder the user chose or dropped, prepared in the browser: what will be sent, what is
 * left out and why, and which files seem to hold credentials. Nothing leaves the machine
 * until the user confirms the review.
 */

export interface FolderFile { file: File; /** Path including the folder name, with forward slashes. */ path: string }

export type FolderFileCategory = 'code' | 'document' | 'data' | 'image' | 'other';

export interface PlannedFile {
    /** Relative to the folder root. */
    path: string;
    size: number;
    file: File;
    category: FolderFileCategory;
    /** Sent unless the user unchecks it. */
    include: boolean;
    /** Why the file is left out for good (dependencies, binaries, size…). */
    skip?: string;
    /** Left out by the folder's .gitignore; the user may include these. */
    gitignored?: boolean;
    /** Credentials detected inside; unchecked until the user decides. */
    secrets?: string[];
}

export interface FolderPlan { root: string; files: PlannedFile[] }

const SECRET_SCAN_BYTES = 2 * 1024 * 1024;

function category(path: string): FolderFileCategory {
    if (projectImageMimeType(path)) return 'image';
    if (projectDocumentFormat(path)) return 'document';
    if (['csv', 'tsv', 'json', 'xml', 'yaml', 'yml'].includes(fileExtension(path))) return 'data';
    if (['md', 'txt', 'rst', 'tex', 'bib', 'html', 'htm'].includes(fileExtension(path))) return 'other';
    return 'code';
}

/** Files chosen with the folder picker (each one carries webkitRelativePath). */
export function pickedFolderFiles(files: File[]): FolderFile[] {
    return files.map(file => ({ file, path: (file.webkitRelativePath || file.name).replace(/\\/g, '/') }));
}

/** Runs `task` over `items` with a few at a time, so large folders do not freeze the page. */
async function eachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) await task(items[next++]);
    }));
}

export async function planFolderUpload(files: FolderFile[]): Promise<FolderPlan> {
    const root = files[0]?.path.split('/')[0] || 'carpeta';
    const relative = (path: string) => path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
    const gitignores = await Promise.all(files.filter(({ path }) => /(^|\/)\.gitignore$/.test(relative(path)))
        .map(async ({ file, path }) => ({ path: relative(path), content: (await file.text()).slice(0, 200_000) })));
    const ignored = createIgnoreMatcher(gitignores);
    const planned: PlannedFile[] = files.map(({ file, path }) => {
        const rel = relative(path);
        const skip = projectSkipReason(rel, file.size) ?? undefined;
        const gitignored = !skip && ignored(rel);
        return { path: rel, size: file.size, file, category: category(rel), include: !skip && !gitignored, ...(skip ? { skip } : {}), ...(gitignored ? { gitignored } : {}) };
    }).sort((a, b) => a.path.localeCompare(b.path));
    // Credentials inside text files: flagged and unchecked; the user decides.
    const scannable = planned.filter(item => !item.skip && (item.category === 'code' || item.category === 'data' || item.category === 'other') && item.size <= SECRET_SCAN_BYTES);
    await eachLimited(scannable, 8, async item => {
        const matches = findSecrets(await item.file.text());
        if (!matches.length) return;
        item.secrets = [...new Set(matches.map(m => `línea ${m.line}: ${m.kind}`))].slice(0, 5);
        item.include = false;
    });
    return { root, files: planned };
}

/** Zips the chosen files under the folder name; images and documents are stored without recompressing. */
export async function zipFolderPlan(plan: FolderPlan, paths: Set<string>, onProgress?: (fraction: number) => void): Promise<File> {
    const chosen = plan.files.filter(item => paths.has(item.path));
    if (!chosen.length) throw new Error('No hay archivos seleccionados.');
    if (chosen.length > MAX_PROJECT_FILES) throw new Error(`Seleccionaste ${chosen.length} archivos; el máximo es ${MAX_PROJECT_FILES}. Desmarca carpetas que no hagan falta.`);
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    // The bytes go in as a promise: JSZip reads them when it writes each entry.
    for (const item of chosen) zip.file(`${plan.root}/${item.path}`, item.file.arrayBuffer(), isCompressedFormat(item.path) ? { compression: 'STORE' } : undefined);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } }, meta => onProgress?.(meta.percent / 100));
    if (blob.size > MAX_PROJECT_ZIP_BYTES) {
        throw new Error(`La carpeta comprimida ocupa ${(blob.size / 1024 / 1024).toFixed(0)} MB; el máximo es ${MAX_PROJECT_ZIP_BYTES / 1024 / 1024} MB. Desmarca archivos grandes (vídeos, imágenes, PDF escaneados) o elige una subcarpeta.`);
    }
    return new File([blob], `${plan.root}.zip`, { type: 'application/zip' });
}

/** Dependency and build folders (node_modules…) can hold thousands of files that are never sent. */
function isSkippedDirectory(name: string): boolean {
    return projectSkipReason(`${name}/x`, 0) === 'dependencias o compilados';
}

// ------------------------------------------------------ directory picker ---

/** The parts of the File System Access API used here (not yet in TypeScript's DOM lib). */
interface PickedDirectory { kind: 'directory'; name: string; values(): AsyncIterable<PickedDirectory | PickedFile> }
interface PickedFile { kind: 'file'; name: string; getFile(): Promise<File> }
type DirectoryPicker = (options?: { id?: string; mode?: 'read' }) => Promise<PickedDirectory>;

/**
 * Asks for a folder without listing it first. The webkitdirectory input enumerates every
 * file, node_modules included, and the browser then asks to confirm "121.651 archivos";
 * walking the handle lets ignored folders be skipped without opening them.
 * Returns undefined when the browser lacks the picker (Firefox, Safari), null when the user cancels.
 */
export async function pickDirectory(): Promise<PickedDirectory | null | undefined> {
    const picker = typeof window === 'undefined' ? undefined : (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    if (!picker) return undefined;
    // Called on window: the native picker throws "Illegal invocation" when detached.
    try { return await picker.call(window, { id: 'chat-project-folder', mode: 'read' }); }
    catch (err) {
        if ((err as Error).name === 'AbortError') return null;
        throw err;
    }
}

/** Files opened at once; each getFile is a round trip to the browser process. */
const READ_CONCURRENCY = 32;

/**
 * Walks the folder: subfolders are listed in parallel and the files opened a few dozen at a
 * time. Opening them one by one took minutes on folders with thousands of files.
 */
export async function readPickedDirectory(directory: PickedDirectory, onProgress?: (files: number) => void): Promise<FolderFile[]> {
    const handles: { handle: PickedFile; path: string }[] = [];
    const walk = async (entry: PickedDirectory, prefix: string): Promise<void> => {
        const subfolders: Promise<void>[] = [];
        for await (const child of entry.values()) {
            if (child.kind === 'file') handles.push({ handle: child, path: `${prefix}${child.name}` });
            else if (!isSkippedDirectory(child.name)) subfolders.push(walk(child, `${prefix}${child.name}/`));
        }
        await Promise.all(subfolders);
    };
    await walk(directory, `${directory.name}/`);
    const files: FolderFile[] = [];
    await eachLimited(handles, READ_CONCURRENCY, async ({ handle, path }) => {
        files.push({ file: await handle.getFile(), path });
        if (files.length % 100 === 0) onProgress?.(files.length);
    });
    return files;
}

// --------------------------------------------------------- drag and drop ---

/**
 * Folders dropped on the chat. The entries must be taken during the drop event itself
 * (the browser clears them afterwards); reading them can continue asynchronously.
 */
export function droppedDirectories(dataTransfer: DataTransfer): FileSystemDirectoryEntry[] {
    return Array.from(dataTransfer.items ?? [])
        .map(item => item.webkitGetAsEntry?.() ?? null)
        .filter((entry): entry is FileSystemDirectoryEntry => Boolean(entry?.isDirectory));
}

export async function readDroppedDirectory(directory: FileSystemDirectoryEntry): Promise<FolderFile[]> {
    const entries: { entry: FileSystemFileEntry; path: string }[] = [];
    const walk = async (entry: FileSystemDirectoryEntry, prefix: string): Promise<void> => {
        const reader = entry.createReader();
        const subfolders: Promise<void>[] = [];
        // readEntries returns the children in batches until it returns an empty one.
        for (;;) {
            const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
            if (!batch.length) break;
            for (const child of batch) {
                if (child.isFile) entries.push({ entry: child as FileSystemFileEntry, path: `${prefix}${child.name}` });
                else if (!isSkippedDirectory(child.name)) subfolders.push(walk(child as FileSystemDirectoryEntry, `${prefix}${child.name}/`));
            }
        }
        await Promise.all(subfolders);
    };
    await walk(directory, `${directory.name}/`);
    const files: FolderFile[] = [];
    await eachLimited(entries, READ_CONCURRENCY, async ({ entry, path }) => {
        files.push({ file: await new Promise<File>((ok, fail) => entry.file(ok, fail)), path });
    });
    return files;
}

/** The chat's drop zone and the attachment panel live in different components; this links them. */
export const folderDropEvents = typeof window === 'undefined' ? null : new EventTarget();
