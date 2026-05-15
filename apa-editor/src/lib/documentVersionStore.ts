/**
 * documentVersionStore.ts
 * Historial de versiones del documento con persistencia en servidor.
 * Inspirado en Cline's checkpoint manager y OpenClaw session compaction.
 *
 * - Guarda snapshots circulares (máx MAX_VERSIONS_PER_SESSION) de los bloques
 *   antes de cada operación de edición del agente.
 * - Persiste en data/document-versions/<sessionId>.json
 * - API: snapshotVersion, listVersions, restoreVersion
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'crypto';

const MAX_VERSIONS_PER_SESSION = 10;
const VERSIONS_DIR = path.join(process.cwd(), 'data', 'document-versions');
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface DocumentVersion {
    /** ID único de la versión */
    id: string;
    /** Timestamp de creación */
    timestamp: number;
    /** Primeros 80 chars del mensaje que causó el cambio */
    messageSnippet: string;
    /** Cantidad de bloques */
    blockCount: number;
    /** SHA-256 de JSON.stringify(blocks) — para detectar duplicados */
    checksum: string;
    /** Snapshot completo de los bloques */
    blocks: any[];
}

interface VersionStore {
    sessionId: string;
    versions: DocumentVersion[];
}

function ensureVersionsDir(): void {
    if (!fs.existsSync(VERSIONS_DIR)) {
        fs.mkdirSync(VERSIONS_DIR, { recursive: true });
    }
}

function storePath(sessionId: string): string {
    if (!SESSION_ID_RE.test(sessionId)) {
        throw new Error('Invalid session id');
    }

    const baseDir = path.resolve(VERSIONS_DIR);
    const resolved = path.resolve(baseDir, `${sessionId}.json`);
    const relative = path.relative(baseDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Invalid session path');
    }

    return resolved;
}

function loadStore(sessionId: string): VersionStore {
    const p = storePath(sessionId);
    if (!fs.existsSync(p)) return { sessionId, versions: [] };
    try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
        return { sessionId, versions: [] };
    }
}

function saveStore(store: VersionStore): void {
    ensureVersionsDir();
    fs.writeFileSync(storePath(store.sessionId), JSON.stringify(store, null, 2), 'utf8');
}

function checksumBlocks(blocks: any[]): string {
    return createHash('sha256').update(JSON.stringify(blocks)).digest('hex').slice(0, 16);
}

/**
 * Guarda un snapshot de los bloques actuales antes de aplicar cambios.
 * Si el checksum es idéntico al último snapshot, no guarda (sin cambio real).
 * Mantiene un máximo de MAX_VERSIONS_PER_SESSION versiones por sesión (circular).
 */
export function snapshotVersion(sessionId: string, blocks: any[], messageSnippet: string): DocumentVersion | null {
    if (!sessionId || !Array.isArray(blocks) || blocks.length === 0) return null;

    const checksum = checksumBlocks(blocks);
    const store = loadStore(sessionId);

    // No guardar si el contenido es idéntico al último snapshot
    if (store.versions.length > 0 && store.versions[store.versions.length - 1].checksum === checksum) {
        return null;
    }

    const version: DocumentVersion = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        messageSnippet: messageSnippet.slice(0, 80),
        blockCount: blocks.length,
        checksum,
        blocks,
    };

    store.versions.push(version);

    // Circular: mantener solo las últimas N versiones
    if (store.versions.length > MAX_VERSIONS_PER_SESSION) {
        store.versions = store.versions.slice(-MAX_VERSIONS_PER_SESSION);
    }

    saveStore(store);
    return version;
}

/**
 * Lista las versiones guardadas para una sesión (sin los bloques para reducir payload).
 */
export function listVersions(sessionId: string): Omit<DocumentVersion, 'blocks'>[] {
    const store = loadStore(sessionId);
    return store.versions.map(({ id, timestamp, messageSnippet, blockCount, checksum }) => ({
        id, timestamp, messageSnippet, blockCount, checksum,
    })).reverse(); // más reciente primero
}

/**
 * Recupera los bloques de una versión específica por ID.
 * Retorna null si la versión no existe.
 */
export function restoreVersion(sessionId: string, versionId: string): any[] | null {
    const store = loadStore(sessionId);
    const version = store.versions.find(v => v.id === versionId);
    return version?.blocks ?? null;
}
