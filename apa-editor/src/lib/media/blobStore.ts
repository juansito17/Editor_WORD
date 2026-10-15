import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AwsClient } from 'aws4fetch';

/**
 * Where the bytes of media attachments live. Metadata stays in Postgres (or the JSON files);
 * only the immutable payloads (`<id>.bin`, `<id>.text.zip`) go through this interface.
 *
 * - `MEDIA_STORAGE=fs` (default): files under `<state dir>/media`, as before.
 * - `MEDIA_STORAGE=s3`: any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO), so several
 *   app instances can share the files and the server needs no persistent disk.
 */
export interface BlobStore {
    readonly kind: 'fs' | 's3';
    /** The whole object, or null when it does not exist. */
    get(key: string): Promise<Buffer | null>;
    put(key: string, bytes: Buffer): Promise<void>;
    exists(key: string): Promise<boolean>;
    /** Removing a missing object is not an error. */
    delete(key: string): Promise<void>;
}

const KEY_RE = /^[a-f0-9]{64}(?:\.bin|\.text\.zip)$/;

function assertKey(key: string) {
    if (!KEY_RE.test(key)) throw new Error(`Invalid blob key: ${key}`);
}

export function mediaRoot(): string {
    return path.join(process.env.APA_EDITOR_STATE_DIR || path.join(process.cwd(), 'data'), 'media');
}

export function createFsBlobStore(root = mediaRoot()): BlobStore {
    const file = (key: string) => { assertKey(key); return path.join(root, key); };
    return {
        kind: 'fs',
        async get(key) {
            try { return await fs.readFile(file(key)); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
        },
        async put(key, bytes) {
            const target = file(key);
            await fs.mkdir(root, { recursive: true });
            // Content-addressed: write once through a temp file, so a reader never sees half an object.
            const temp = `${target}.${randomUUID()}.tmp`;
            await fs.writeFile(temp, bytes, { mode: 0o600 });
            await fs.rename(temp, target);
        },
        async exists(key) {
            return Boolean(await fs.stat(file(key)).catch(() => null));
        },
        async delete(key) {
            await fs.rm(file(key), { force: true });
        },
    };
}

export interface S3BlobStoreConfig {
    /** e.g. https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com */
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    /** Prefix inside the bucket, without slashes at the ends. */
    prefix?: string;
    fetch?: typeof fetch;
}

export function createS3BlobStore(config: S3BlobStoreConfig): BlobStore {
    const client = new AwsClient({
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        region: config.region || 'auto',
        service: 's3',
    });
    const base = `${config.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(config.bucket)}`;
    const prefix = config.prefix?.replace(/^\/+|\/+$/g, '');
    const url = (key: string) => { assertKey(key); return `${base}/${prefix ? `${prefix}/` : ''}${key}`; };
    const send = async (key: string, init: RequestInit) => {
        const request = await client.sign(url(key), init);
        return (config.fetch ?? fetch)(request);
    };
    const fail = async (action: string, response: Response) => {
        const detail = (await response.text().catch(() => '')).slice(0, 300);
        return new Error(`Almacenamiento S3: ${action} falló con HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
    };
    return {
        kind: 's3',
        async get(key) {
            const response = await send(key, { method: 'GET' });
            if (response.status === 404) return null;
            if (!response.ok) throw await fail('la lectura', response);
            return Buffer.from(await response.arrayBuffer());
        },
        async put(key, bytes) {
            const response = await send(key, { method: 'PUT', body: new Uint8Array(bytes), headers: { 'Content-Type': 'application/octet-stream' } });
            if (!response.ok) throw await fail('la escritura', response);
        },
        async exists(key) {
            const response = await send(key, { method: 'HEAD' });
            if (response.status === 404) return false;
            if (!response.ok) throw await fail('la consulta', response);
            return true;
        },
        async delete(key) {
            const response = await send(key, { method: 'DELETE' });
            if (!response.ok && response.status !== 404) throw await fail('el borrado', response);
        },
    };
}

function requiredEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`MEDIA_STORAGE=s3 requiere ${name}.`);
    return value;
}

export function isS3MediaStorage(): boolean {
    return process.env.MEDIA_STORAGE?.trim().toLowerCase() === 's3';
}

let cached: { signature: string; store: BlobStore } | undefined;

/** The store chosen by `MEDIA_STORAGE`; rebuilt when the variables change (tests). */
export function blobStore(): BlobStore {
    const signature = isS3MediaStorage()
        ? ['s3', process.env.S3_ENDPOINT, process.env.S3_BUCKET, process.env.S3_ACCESS_KEY_ID, process.env.S3_REGION, process.env.S3_PREFIX].join('|')
        : `fs|${mediaRoot()}`;
    if (cached?.signature === signature) return cached.store;
    const store = isS3MediaStorage()
        ? createS3BlobStore({
            endpoint: requiredEnv('S3_ENDPOINT'),
            bucket: requiredEnv('S3_BUCKET'),
            accessKeyId: requiredEnv('S3_ACCESS_KEY_ID'),
            secretAccessKey: requiredEnv('S3_SECRET_ACCESS_KEY'),
            region: process.env.S3_REGION?.trim() || undefined,
            prefix: process.env.S3_PREFIX?.trim() || undefined,
        })
        : createFsBlobStore();
    cached = { signature, store };
    return store;
}
