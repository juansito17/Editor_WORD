import fs from 'node:fs/promises';
import JSZip from 'jszip';
import type { ProjectFileEntry, ProjectManifest } from './types';
import { MediaError, projectTextPath, readMedia } from './store';
import { MAX_PROJECT_FILES, isProjectDataFile, projectDocumentFormat, projectImageMimeType, projectSkipReason } from './projectFilter';
import { createIgnoreMatcher } from './projectIgnore';
import { findSecrets } from './projectSecrets';

/**
 * An uploaded folder is stored as the ZIP the user sent; its manifest lists what the agent
 * can read. Files are taken out of the ZIP on demand, never unpacked to disk. The text of
 * the documents (PDF, Word, Excel, PowerPoint) is extracted once and kept in a second ZIP
 * next to it.
 */

/** Guards against ZIP bombs: the uncompressed size of the kept files. */
const MAX_PROJECT_UNCOMPRESSED_BYTES = 800 * 1024 * 1024;

type ProjectEntries = { root: string; entries: Map<string, JSZip.JSZipObject>; omitted: number };

/** Relative path with forward slashes, or null for paths that could escape the folder. */
function normalizeEntryPath(name: string): string | null {
    const segments = name.replace(/\\/g, '/').split('/').filter(segment => segment && segment !== '.');
    if (!segments.length || segments.some(segment => segment === '..' || segment.includes(':'))) return null;
    return segments.join('/');
}

function declaredSize(file: JSZip.JSZipObject): number | undefined {
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    return typeof size === 'number' && size >= 0 ? size : undefined;
}

async function projectEntries(zip: JSZip, fallbackName: string): Promise<ProjectEntries> {
    const files = Object.values(zip.files).filter(file => !file.dir)
        .map(file => ({ file, path: normalizeEntryPath(file.name) }))
        .filter((item): item is { file: JSZip.JSZipObject; path: string } => item.path !== null);
    // A folder upload puts every file under the folder name; that folder is the root.
    const first = files[0]?.path.split('/')[0];
    const nested = first && files.every(({ path }) => path.includes('/') && path.split('/')[0] === first);
    const root = nested ? first : fallbackName.replace(/\.zip$/i, '');
    const relative = (path: string) => nested ? path.slice(first.length + 1) : path;
    // The folder's own .gitignore files also decide what is left out.
    const gitignores = await Promise.all(files.filter(({ path }) => /(^|\/)\.gitignore$/.test(relative(path)))
        .map(async ({ file, path }) => ({ path: relative(path), content: (await file.async('string')).slice(0, 200_000) })));
    const ignored = createIgnoreMatcher(gitignores);
    const entries = new Map<string, JSZip.JSZipObject>();
    let omitted = 0;
    for (const { file, path } of files.sort((a, b) => a.path.localeCompare(b.path))) {
        const name = relative(path);
        if (projectSkipReason(name, declaredSize(file) ?? 0) || ignored(name) || entries.size >= MAX_PROJECT_FILES) { omitted++; continue; }
        entries.set(name, file);
    }
    return { root, entries, omitted };
}

function isImage(bytes: Buffer, mimeType: string): boolean {
    if (mimeType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (mimeType === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216;
    if (mimeType === 'image/gif') return /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6));
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

/** UTF-8 text without NUL bytes, or null for binary content. */
export function decodeProjectText(bytes: Buffer): string | null {
    if (bytes.subarray(0, 8000).includes(0)) return null;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
    catch { return null; }
}

function countLines(text: string): number {
    return text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
}

export interface IndexedProject {
    manifest: ProjectManifest;
    /** Extracted text of each document, by path. */
    extracted: Map<string, string>;
}

export async function indexProjectArchive(bytes: Buffer, name: string, onProgress?: (done: number, total: number) => void): Promise<IndexedProject> {
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(bytes); }
    catch { throw new MediaError('El archivo ZIP no es válido.', 415); }
    const { root, entries, omitted: skipped } = await projectEntries(zip, name);
    const { extractProjectDocument } = await import('./projectDocuments');
    let omitted = skipped;
    let total = 0;
    let images = 0;
    let done = 0;
    const files: ProjectFileEntry[] = [];
    const extracted = new Map<string, string>();
    for (const [path, file] of entries) {
        onProgress?.(done++, entries.size);
        const declared = declaredSize(file);
        if (declared !== undefined && total + declared > MAX_PROJECT_UNCOMPRESSED_BYTES) throw new MediaError('La carpeta descomprimida supera los 800 MB.', 413);
        const content = await file.async('nodebuffer');
        total += content.length;
        if (total > MAX_PROJECT_UNCOMPRESSED_BYTES) throw new MediaError('La carpeta descomprimida supera los 800 MB.', 413);
        // The declared size can lie; the real one decides.
        if (projectSkipReason(path, content.length)) { omitted++; continue; }
        const mimeType = projectImageMimeType(path);
        if (mimeType) {
            if (isImage(content, mimeType)) files.push({ path, size: content.length, kind: 'image', image: ++images, mimeType });
            else files.push({ path, size: content.length, kind: 'binary' });
            continue;
        }
        const format = projectDocumentFormat(path);
        if (format) {
            try {
                const { text, meta } = await extractProjectDocument(format, content);
                extracted.set(path, text);
                const secrets = findSecrets(text).length;
                files.push({ path, size: content.length, kind: 'document', format, lines: countLines(text), meta,
                    ...(format === 'xlsx' && meta.sheets?.some(sheet => sheet.rows > 1) ? { table: true } : {}), ...(secrets ? { secrets } : {}) });
            } catch (error) {
                files.push({ path, size: content.length, kind: 'binary', format, error: `No se pudo leer el ${format.toUpperCase()}: ${(error as Error).message}`.slice(0, 300) });
            }
            continue;
        }
        const text = decodeProjectText(content);
        if (text === null) { files.push({ path, size: content.length, kind: 'binary' }); continue; }
        const secrets = findSecrets(text).length;
        files.push({ path, size: content.length, kind: 'text', lines: countLines(text), ...(isProjectDataFile(path) ? { table: true } : {}), ...(secrets ? { secrets } : {}) });
    }
    onProgress?.(entries.size, entries.size);
    if (!files.some(file => file.kind === 'text' || file.kind === 'document')) {
        throw new MediaError('La carpeta no contiene archivos legibles (texto, código, PDF, Word, Excel o PowerPoint).', 422);
    }
    return { manifest: { root, files, omitted, ...(extracted.size ? { extracted: true } : {}) }, extracted };
}

/** ZIP with the extracted text of the documents, stored next to the folder's ZIP. */
export async function packProjectText(extracted: Map<string, string>): Promise<Buffer | null> {
    if (!extracted.size) return null;
    const zip = new JSZip();
    for (const [path, text] of extracted) zip.file(path, text);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

type LoadedProject = { manifest: ProjectManifest; entries: Map<string, JSZip.JSZipObject>; texts: JSZip | null };
const loaded = new Map<string, Promise<LoadedProject>>();

/** The agent reads many files in a row; the parsed ZIPs of the latest folders stay in memory. */
function loadProject(id: string): Promise<LoadedProject> {
    let pending = loaded.get(id);
    if (!pending) {
        pending = readMedia(id).then(async ({ attachment, bytes }) => {
            if (attachment.kind !== 'project' || !attachment.project) throw new MediaError('Este adjunto no es una carpeta de proyecto.', 422);
            const texts = attachment.project.extracted ? await fs.readFile(projectTextPath(id)).then(buffer => JSZip.loadAsync(buffer), () => null) : null;
            return { manifest: attachment.project, entries: (await projectEntries(await JSZip.loadAsync(bytes), attachment.name)).entries, texts };
        });
        loaded.set(id, pending);
        pending.catch(() => loaded.delete(id));
        while (loaded.size > 4) loaded.delete(loaded.keys().next().value!);
    }
    return pending;
}

export function forgetLoadedProject(id: string): void {
    loaded.delete(id);
}

export async function readProjectManifest(id: string): Promise<ProjectManifest> {
    return (await loadProject(id)).manifest;
}

async function findEntry(id: string, path: string) {
    const project = await loadProject(id);
    const normalized = normalizeEntryPath(path.trim()) ?? '';
    const entry = project.manifest.files.find(file => file.path === normalized);
    if (!entry) throw new MediaError(`El archivo "${path}" no está en la carpeta ${project.manifest.root}.`, 404);
    return { project, entry };
}

/** Bytes of one listed file, as uploaded. */
export async function readProjectFile(id: string, path: string): Promise<{ entry: ProjectFileEntry; bytes: Buffer }> {
    const { project, entry } = await findEntry(id, path);
    const file = project.entries.get(entry.path);
    if (!file) throw new MediaError(`El archivo "${path}" no está en la carpeta ${project.manifest.root}.`, 404);
    return { entry, bytes: await file.async('nodebuffer') };
}

/** Text of a listed file: the file itself, or the text extracted from a document. Null for images and binaries. */
export async function readProjectText(id: string, path: string): Promise<{ entry: ProjectFileEntry; text: string | null }> {
    const { project, entry } = await findEntry(id, path);
    if (entry.kind === 'document') {
        const file = project.texts?.file(entry.path);
        return { entry, text: file ? await file.async('string') : null };
    }
    if (entry.kind !== 'text') return { entry, text: null };
    const file = project.entries.get(entry.path);
    return { entry, text: file ? decodeProjectText(await file.async('nodebuffer')) : null };
}
