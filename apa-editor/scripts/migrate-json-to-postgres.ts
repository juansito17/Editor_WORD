/**
 * Copies the JSON stores under data/ and .cache/ into Postgres. The files are only read, never
 * modified or deleted, so they stay as a backup (and STORAGE_BACKEND=file still works).
 * Idempotent: sessions are rewritten from their file, everything else is inserted if missing.
 *
 *   npm run db:import             import everything
 *   npm run db:import -- --verify import, then compare every session with its file
 *   npm run db:import -- --verify-only
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

if (fs.existsSync('.env.local')) process.loadEnvFile('.env.local');
process.env.STORAGE_BACKEND = 'postgres';

const args = new Set(process.argv.slice(2));
const verifyOnly = args.has('--verify-only');
const verify = verifyOnly || args.has('--verify');

const ROOT = process.cwd();
const SESSIONS_DIR = path.join(ROOT, 'data', 'sessions');
const IMAGES_DIR = path.join(ROOT, 'data', 'images');
const VERSIONS_DIR = path.join(ROOT, 'data', 'document-versions');
const MEDIA_DIR = path.join(process.env.APA_EDITOR_STATE_DIR || path.join(ROOT, 'data'), 'media');
const CACHE_FILE = path.join(ROOT, '.cache', 'apa-cache.json');
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function jsonFiles(dir: string, exclude: string[] = []): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter(name => name.endsWith('.json') && !exclude.includes(name))
        .sort()
        .map(name => path.join(dir, name));
}

function readJson(file: string): any {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function mb(bytes: number) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const failures: string[] = [];
function fail(what: string, error: unknown) {
    const message = `${what}: ${error instanceof Error ? error.message : String(error)}`;
    failures.push(message);
    console.error(`  ✗ ${message}`);
}

async function main() {
    const { getDb, closeDb } = await import('../src/lib/db/client');
    const schema = await import('../src/lib/db/schema');
    const { pgSessionStore } = await import('../src/lib/storage/pgSessionStore');
    const db = await getDb();

    const sessionFiles = jsonFiles(SESSIONS_DIR, ['_index.json']);

    if (!verifyOnly) {
        console.log(`Sesiones: ${sessionFiles.length} archivos`);
        let done = 0;
        for (const file of sessionFiles) {
            const id = path.basename(file, '.json');
            const started = Date.now();
            try {
                if (!SESSION_ID_RE.test(id)) throw new Error('id de sesión inválido');
                const size = fs.statSync(file).size;
                const session = readJson(file);
                await pgSessionStore.putMany([{ ...session, id }]);
                done++;
                console.log(`  [${done}/${sessionFiles.length}] ${id} (${mb(size)}) ${Date.now() - started} ms`);
            } catch (error) {
                fail(`sesión ${id}`, error);
            }
        }

        const imageFiles = jsonFiles(IMAGES_DIR);
        console.log(`Imágenes: ${imageFiles.length}`);
        for (const file of imageFiles) {
            const hash = path.basename(file, '.json');
            try {
                const { data, mimeType } = readJson(file);
                if (typeof data !== 'string' || typeof mimeType !== 'string') throw new Error('formato inesperado');
                await db.insert(schema.images).values({ hash, mimeType, size: data.length, data }).onConflictDoNothing();
            } catch (error) {
                fail(`imagen ${hash}`, error);
            }
        }

        const versionFiles = jsonFiles(VERSIONS_DIR);
        console.log(`Versiones de documento: ${versionFiles.length} sesiones`);
        for (const file of versionFiles) {
            try {
                const store = readJson(file);
                const sessionId = String(store.sessionId ?? path.basename(file, '.json'));
                for (const version of store.versions ?? []) {
                    await db.insert(schema.documentVersions).values({
                        id: String(version.id),
                        sessionId,
                        timestamp: Number(version.timestamp) || 0,
                        messageSnippet: String(version.messageSnippet ?? ''),
                        blockCount: Number(version.blockCount) || 0,
                        checksum: String(version.checksum ?? ''),
                        blocks: version.blocks ?? [],
                    }).onConflictDoNothing();
                }
            } catch (error) {
                fail(`versiones ${path.basename(file)}`, error);
            }
        }

        const attachmentFiles = jsonFiles(MEDIA_DIR);
        const jobFiles = jsonFiles(path.join(MEDIA_DIR, 'jobs'));
        console.log(`Media: ${attachmentFiles.length} archivos, ${jobFiles.length} tareas`);
        for (const file of attachmentFiles) {
            try {
                const attachment = readJson(file);
                await db.insert(schema.mediaAttachments)
                    .values({ id: String(attachment.id), size: Number(attachment.size) || 0, attachment })
                    .onConflictDoNothing();
            } catch (error) {
                fail(`media ${path.basename(file)}`, error);
            }
        }
        for (const file of jobFiles) {
            try {
                const job = readJson(file);
                await db.insert(schema.mediaJobs)
                    .values({ id: String(job.id), status: String(job.status), updatedAt: String(job.updatedAt ?? ''), job })
                    .onConflictDoNothing();
            } catch (error) {
                fail(`tarea ${path.basename(file)}`, error);
            }
        }

        if (fs.existsSync(CACHE_FILE)) {
            try {
                const entries = Object.entries(readJson(CACHE_FILE) as Record<string, any>);
                console.log(`Caché: ${entries.length} entradas`);
                for (const [key, entry] of entries) {
                    const hasTs = entry && typeof entry === 'object' && 'ts' in entry;
                    await db.insert(schema.cacheEntries)
                        .values({ key, value: hasTs ? entry.v ?? null : entry, ts: hasTs ? Number(entry.ts) || 0 : 0 })
                        .onConflictDoNothing();
                }
            } catch (error) {
                fail('caché', error);
            }
        }
    }

    if (verify) {
        console.log(`Verificando ${sessionFiles.length} sesiones…`);
        let matched = 0;
        for (const file of sessionFiles) {
            const id = path.basename(file, '.json');
            try {
                const original = { ...readJson(file), id };
                const stored = await pgSessionStore.read(id);
                if (!stored) throw new Error('no está en la base de datos');
                const copy = JSON.parse(await new Response(stored.body).text());
                if (!isDeepStrictEqual(copy, original)) {
                    const differing = [...new Set([...Object.keys(original), ...Object.keys(copy)])]
                        .filter(key => !isDeepStrictEqual(copy[key], original[key]));
                    throw new Error(`difiere en: ${differing.join(', ')}`);
                }
                matched++;
            } catch (error) {
                fail(`verificación ${id}`, error);
            }
        }
        console.log(`  ${matched}/${sessionFiles.length} sesiones idénticas`);
    }

    const counts = await Promise.all([
        db.$count(schema.sessions), db.$count(schema.chatMessages), db.$count(schema.images),
        db.$count(schema.documentVersions), db.$count(schema.mediaAttachments), db.$count(schema.cacheEntries),
    ]);
    console.log(`\nEn Postgres: ${counts[0]} sesiones, ${counts[1]} mensajes, ${counts[2]} imágenes, ${counts[3]} versiones, ${counts[4]} media, ${counts[5]} entradas de caché`);
    await closeDb();

    if (failures.length) {
        console.error(`\n${failures.length} error(es):`);
        for (const message of failures) console.error(`  - ${message}`);
        process.exitCode = 1;
    } else {
        console.log('Sin errores.');
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
