/**
 * documentVersionStore.ts
 * Historial de versiones del documento con persistencia en servidor.
 * Inspirado en Cline's checkpoint manager y OpenClaw session compaction.
 *
 * - Guarda snapshots circulares (máx MAX_VERSIONS_PER_SESSION) de los bloques
 *   antes de cada operación de edición del agente.
 * - Persiste en Postgres (tabla document_versions) o, con STORAGE_BACKEND=file,
 *   en data/document-versions/<sessionId>.json
 * - API: snapshotVersion, listVersions, restoreVersion
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'crypto';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { getDb, isPostgresEnabled } from '@/lib/db/client';
import { documentVersions } from '@/lib/db/schema';
import { warn } from '@/lib/logger';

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

function assertSessionId(sessionId: string) {
    if (!SESSION_ID_RE.test(sessionId)) throw new Error('Invalid session id');
}

const pgVersions = {
    async latestChecksum(sessionId: string): Promise<string | undefined> {
        const db = await getDb();
        const [row] = await db.select({ checksum: documentVersions.checksum }).from(documentVersions)
            .where(eq(documentVersions.sessionId, sessionId))
            .orderBy(desc(documentVersions.seq))
            .limit(1);
        return row?.checksum;
    },
    async add(sessionId: string, version: DocumentVersion) {
        const db = await getDb();
        await db.transaction(async tx => {
            await tx.insert(documentVersions).values({ ...version, sessionId });
            const keep = tx.select({ id: documentVersions.id }).from(documentVersions)
                .where(eq(documentVersions.sessionId, sessionId))
                .orderBy(desc(documentVersions.seq))
                .limit(MAX_VERSIONS_PER_SESSION);
            await tx.delete(documentVersions)
                .where(and(eq(documentVersions.sessionId, sessionId), notInArray(documentVersions.id, keep)));
        });
    },
    async list(sessionId: string): Promise<Omit<DocumentVersion, 'blocks'>[]> {
        const db = await getDb();
        return db.select({
            id: documentVersions.id,
            timestamp: documentVersions.timestamp,
            messageSnippet: documentVersions.messageSnippet,
            blockCount: documentVersions.blockCount,
            checksum: documentVersions.checksum,
        }).from(documentVersions)
            .where(eq(documentVersions.sessionId, sessionId))
            .orderBy(desc(documentVersions.seq));
    },
    async blocks(sessionId: string, versionId: string): Promise<any[] | null> {
        const db = await getDb();
        const [row] = await db.select({ blocks: documentVersions.blocks }).from(documentVersions)
            .where(and(eq(documentVersions.sessionId, sessionId), eq(documentVersions.id, versionId)));
        return (row?.blocks as any[] | undefined) ?? null;
    },
};

let snapshotQueue: Promise<unknown> = Promise.resolve();

/**
 * Guarda un snapshot de los bloques actuales antes de aplicar cambios.
 * Si el checksum es idéntico al último snapshot, no guarda (sin cambio real).
 * Mantiene un máximo de MAX_VERSIONS_PER_SESSION versiones por sesión (circular).
 *
 * Los bloques se copian en el momento de la llamada y los snapshots se escriben en orden,
 * así que quien no espera la promesa (antes de editar) no ve una versión ya modificada.
 * Los errores se registran aunque nadie espere la promesa.
 */
export function snapshotVersion(sessionId: string, blocks: any[], messageSnippet: string): Promise<DocumentVersion | null> {
    if (!sessionId || !Array.isArray(blocks) || blocks.length === 0) return Promise.resolve(null);
    if (!SESSION_ID_RE.test(sessionId)) {
        const rejected = Promise.reject(new Error('Invalid session id'));
        rejected.catch(err => warn(`[document-versions] ${String(err)}`));
        return rejected;
    }

    const json = JSON.stringify(blocks);
    const snapshot = JSON.parse(json) as any[];
    const checksum = createHash('sha256').update(json).digest('hex').slice(0, 16);
    const timestamp = Date.now();
    const version: DocumentVersion = {
        id: `${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp,
        messageSnippet: messageSnippet.slice(0, 80),
        blockCount: snapshot.length,
        checksum,
        blocks: snapshot,
    };

    const write = async (): Promise<DocumentVersion | null> => {
        if (isPostgresEnabled()) {
            // No guardar si el contenido es idéntico al último snapshot
            if (await pgVersions.latestChecksum(sessionId) === checksum) return null;
            await pgVersions.add(sessionId, version);
            return version;
        }
        const store = loadStore(sessionId);
        if (store.versions[store.versions.length - 1]?.checksum === checksum) return null;
        store.versions.push(version);
        // Circular: mantener solo las últimas N versiones
        if (store.versions.length > MAX_VERSIONS_PER_SESSION) {
            store.versions = store.versions.slice(-MAX_VERSIONS_PER_SESSION);
        }
        saveStore(store);
        return version;
    };

    const result = snapshotQueue.then(write, write);
    snapshotQueue = result.catch(err => warn(`[document-versions] snapshot failed for ${sessionId}: ${String(err)}`));
    return result;
}

/**
 * Lista las versiones guardadas para una sesión (sin los bloques para reducir payload).
 */
export async function listVersions(sessionId: string): Promise<Omit<DocumentVersion, 'blocks'>[]> {
    if (isPostgresEnabled()) {
        assertSessionId(sessionId);
        return pgVersions.list(sessionId);
    }
    const store = loadStore(sessionId);
    return store.versions.map(({ id, timestamp, messageSnippet, blockCount, checksum }) => ({
        id, timestamp, messageSnippet, blockCount, checksum,
    })).reverse(); // más reciente primero
}

/**
 * Recupera los bloques de una versión específica por ID.
 * Retorna null si la versión no existe.
 */
export async function restoreVersion(sessionId: string, versionId: string): Promise<any[] | null> {
    if (isPostgresEnabled()) {
        assertSessionId(sessionId);
        return pgVersions.blocks(sessionId, versionId);
    }
    const store = loadStore(sessionId);
    const version = store.versions.find(v => v.id === versionId);
    return version?.blocks ?? null;
}
