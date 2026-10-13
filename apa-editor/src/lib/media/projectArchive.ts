import JSZip from 'jszip';
import type { ProjectFileEntry, ProjectManifest } from './types';
import { MediaError, readMedia } from './store';
import { MAX_PROJECT_FILES, projectImageMimeType, projectSkipReason } from './projectFilter';

/**
 * A code project is stored as the ZIP the user uploaded; its manifest lists what the agent
 * can read. Files are taken out of the ZIP on demand, never unpacked to disk.
 */

/** Guards against ZIP bombs: the uncompressed size of the kept files. */
const MAX_PROJECT_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;

type ProjectEntries = { root: string; entries: Map<string, JSZip.JSZipObject>; omitted: number };

/** Relative path with forward slashes, or null for paths that could escape the project. */
function normalizeEntryPath(name: string): string | null {
    const segments = name.replace(/\\/g, '/').split('/').filter(segment => segment && segment !== '.');
    if (!segments.length || segments.some(segment => segment === '..' || segment.includes(':'))) return null;
    return segments.join('/');
}

function declaredSize(file: JSZip.JSZipObject): number | undefined {
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    return typeof size === 'number' && size >= 0 ? size : undefined;
}

function projectEntries(zip: JSZip, fallbackName: string): ProjectEntries {
    const files = Object.values(zip.files).filter(file => !file.dir)
        .map(file => ({ file, path: normalizeEntryPath(file.name) }))
        .filter((item): item is { file: JSZip.JSZipObject; path: string } => item.path !== null);
    // A folder upload puts every file under the folder name; that folder is the project root.
    const first = files[0]?.path.split('/')[0];
    const nested = first && files.every(({ path }) => path.includes('/') && path.split('/')[0] === first);
    const root = nested ? first : fallbackName.replace(/\.zip$/i, '');
    const entries = new Map<string, JSZip.JSZipObject>();
    let omitted = 0;
    for (const { file, path } of files.sort((a, b) => a.path.localeCompare(b.path))) {
        const relative = nested ? path.slice(first.length + 1) : path;
        if (projectSkipReason(relative, declaredSize(file) ?? 0) || entries.size >= MAX_PROJECT_FILES) { omitted++; continue; }
        entries.set(relative, file);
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

export async function indexProjectArchive(bytes: Buffer, name: string): Promise<ProjectManifest> {
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(bytes); }
    catch { throw new MediaError('El archivo ZIP no es válido.', 415); }
    const { root, entries, omitted: skipped } = projectEntries(zip, name);
    let omitted = skipped;
    let total = 0;
    let images = 0;
    const files: ProjectFileEntry[] = [];
    for (const [path, file] of entries) {
        const declared = declaredSize(file);
        if (declared !== undefined && total + declared > MAX_PROJECT_UNCOMPRESSED_BYTES) throw new MediaError('El proyecto descomprimido supera los 300 MB.', 413);
        const content = await file.async('nodebuffer');
        total += content.length;
        if (total > MAX_PROJECT_UNCOMPRESSED_BYTES) throw new MediaError('El proyecto descomprimido supera los 300 MB.', 413);
        // The declared size can lie; the real one decides.
        if (projectSkipReason(path, content.length)) { omitted++; continue; }
        const mimeType = projectImageMimeType(path);
        if (mimeType && isImage(content, mimeType)) {
            files.push({ path, size: content.length, kind: 'image', image: ++images, mimeType });
            continue;
        }
        const text = mimeType ? null : decodeProjectText(content);
        if (text === null) { files.push({ path, size: content.length, kind: 'binary' }); continue; }
        files.push({ path, size: content.length, kind: 'text', lines: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0 });
    }
    if (!files.some(file => file.kind === 'text')) throw new MediaError('La carpeta no contiene archivos de texto o código legibles.', 422);
    return { root, files, omitted };
}

type LoadedProject = { manifest: ProjectManifest; entries: Map<string, JSZip.JSZipObject> };
const loaded = new Map<string, Promise<LoadedProject>>();

/** The agent reads many files in a row; the parsed ZIP of the latest projects stays in memory. */
function loadProject(id: string): Promise<LoadedProject> {
    let pending = loaded.get(id);
    if (!pending) {
        pending = readMedia(id).then(async ({ attachment, bytes }) => {
            if (attachment.kind !== 'project' || !attachment.project) throw new MediaError('Este adjunto no es un proyecto de código.', 422);
            return { manifest: attachment.project, entries: projectEntries(await JSZip.loadAsync(bytes), attachment.name).entries };
        });
        loaded.set(id, pending);
        pending.catch(() => loaded.delete(id));
        while (loaded.size > 4) loaded.delete(loaded.keys().next().value!);
    }
    return pending;
}

export async function readProjectManifest(id: string): Promise<ProjectManifest> {
    return (await loadProject(id)).manifest;
}

/** Bytes of one listed file of the project. */
export async function readProjectFile(id: string, path: string): Promise<{ entry: ProjectFileEntry; bytes: Buffer }> {
    const { manifest, entries } = await loadProject(id);
    const normalized = normalizeEntryPath(path.trim()) ?? '';
    const entry = manifest.files.find(file => file.path === normalized);
    const file = entry && entries.get(entry.path);
    if (!entry || !file) throw new MediaError(`El archivo "${path}" no está en el proyecto ${manifest.root}.`, 404);
    return { entry, bytes: await file.async('nodebuffer') };
}
