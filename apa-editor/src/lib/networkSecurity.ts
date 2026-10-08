import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent } from 'undici';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class ResponseSizeLimitError extends Error {
    constructor(readonly limit: number) {
        super(`Response exceeds ${limit} bytes`);
        this.name = 'ResponseSizeLimitError';
    }
}

export function isPrivateOrReservedIp(address: string): boolean {
    if (net.isIPv4(address)) {
        const [a, b] = address.split('.').map(Number);
        return a === 0
            || a === 10
            || a === 127
            || (a === 100 && b >= 64 && b <= 127)
            || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168)
            || (a === 198 && (b === 18 || b === 19))
            || a >= 224;
    }

    if (net.isIPv6(address)) {
        const normalized = address.toLowerCase().split('%')[0];
        if (normalized.startsWith('::ffff:')) {
            return isPrivateOrReservedIp(normalized.slice('::ffff:'.length));
        }
        return normalized === '::'
            || normalized === '::1'
            || normalized.startsWith('fc')
            || normalized.startsWith('fd')
            || normalized.startsWith('fe8')
            || normalized.startsWith('fe9')
            || normalized.startsWith('fea')
            || normalized.startsWith('feb');
    }

    return true;
}

export type ResolvedPublicUrl = {
    url: URL;
    address: string;
    family: 4 | 6;
};

export async function resolvePublicHttpUrl(rawUrl: string): Promise<ResolvedPublicUrl> {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Unsupported URL protocol');
    if (url.username || url.password) throw new Error('URL credentials are not allowed');

    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
        throw new Error('Blocked host');
    }

    if (net.isIP(hostname)) {
        if (isPrivateOrReservedIp(hostname)) throw new Error('Blocked host');
        return { url, address: hostname, family: net.isIPv6(hostname) ? 6 : 4 };
    }

    const records = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('DNS lookup timeout')), 5_000);
            timer.unref?.();
        }),
    ]);
    if (records.length === 0 || records.some(record => isPrivateOrReservedIp(record.address))) {
        throw new Error('Blocked host');
    }
    const selected = records[0];
    return { url, address: selected.address, family: selected.family as 4 | 6 };
}

export type PublicResource = {
    bytes: Uint8Array;
    headers: Headers;
    status: number;
    url: string;
};

type FetchPublicResourceOptions = {
    headers?: HeadersInit;
    maxBytes: number | ((headers: Headers) => number);
    maxRedirects?: number;
    method?: 'GET' | 'HEAD';
    timeoutMs?: number;
};

async function readLimitedBody(response: Response, limit: number): Promise<Uint8Array> {
    if (limit === 0) {
        await response.body?.cancel();
        return new Uint8Array();
    }
    const declaredLength = Number(response.headers.get('content-length') ?? 0);
    if (declaredLength > limit) throw new ResponseSizeLimitError(limit);
    if (!response.body) {
        return new Uint8Array();
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > limit) {
                await reader.cancel('size limit exceeded');
                throw new ResponseSizeLimitError(limit);
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

export async function fetchPublicResource(rawUrl: string, options: FetchPublicResourceOptions): Promise<PublicResource> {
    const maxRedirects = options.maxRedirects ?? 3;
    let current = rawUrl;

    for (let redirects = 0; redirects <= maxRedirects; redirects++) {
        const safe = await resolvePublicHttpUrl(current);
        const dispatcher = new Agent({
            connect: {
                // Node's happy-eyeballs connect asks with `all: true` and expects a list.
                lookup: (_hostname, options, callback) => (options as { all?: boolean })?.all
                    ? (callback as (error: null, addresses: { address: string; family: number }[]) => void)(null, [{ address: safe.address, family: safe.family }])
                    : callback(null, safe.address, safe.family),
            },
        });
        try {
            const response = await fetch(safe.url, {
                method: options.method ?? 'GET',
                headers: options.headers,
                redirect: 'manual',
                signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
                dispatcher,
            } as RequestInit & { dispatcher: Agent });

            if (REDIRECT_STATUSES.has(response.status)) {
                await response.body?.cancel();
                const location = response.headers.get('location');
                if (!location) throw new Error('Redirect without location');
                if (redirects >= maxRedirects) throw new Error('Too many redirects');
                current = new URL(location, safe.url).toString();
                continue;
            }

            const limit = typeof options.maxBytes === 'function'
                ? options.maxBytes(response.headers)
                : options.maxBytes;
            const bytes = await readLimitedBody(response, limit);
            return { bytes, headers: response.headers, status: response.status, url: safe.url.toString() };
        } finally {
            await dispatcher.close();
        }
    }

    throw new Error('Too many redirects');
}
