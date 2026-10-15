import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, isLoopbackHost, proxy } from '../src/proxy';

describe('API proxy protection', () => {
    afterEach(() => { delete process.env.APA_EDITOR_API_TOKEN; vi.unstubAllEnvs(); });

    it('recognizes loopback hosts only', () => {
        expect(isLoopbackHost('127.0.0.1:3000')).toBe(true);
        expect(isLoopbackHost('localhost:3000')).toBe(true);
        expect(isLoopbackHost('192.168.1.10:3000')).toBe(false);
    });

    it('blocks unauthenticated non-loopback API requests', () => {
        const request = new NextRequest('http://192.168.1.10:3000/api/sessions', {
            headers: { host: '192.168.1.10:3000' },
        });
        expect(proxy(request).status).toBe(401);
    });

    it('allows an explicit bearer token outside loopback', () => {
        process.env.APA_EDITOR_API_TOKEN = 'audit-token';
        const request = new NextRequest('http://editor.example/api/sessions', {
            headers: { host: 'editor.example', authorization: 'Bearer audit-token' },
        });
        expect(proxy(request).status).toBe(200);
    });

    it('keeps a 30 MB body limit on every proxied route', () => {
        const request = (method: string, path: string, bytes: number) => new NextRequest(`http://127.0.0.1:3000${path}`, {
            method,
            headers: { host: '127.0.0.1:3000', 'content-length': String(bytes) },
        });
        const MB = 1024 * 1024;
        expect(proxy(request('POST', '/api/images', 29 * MB)).status).toBe(200);
        expect(proxy(request('POST', '/api/images', 31 * MB)).status).toBe(413);
    });

    it('covers every API route except /api/sessions, which guards itself, and the pages', () => {
        const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
        expect(matches('/api/images')).toBe(true);
        expect(matches('/api/chat-edit')).toBe(true);
        expect(matches('/api/sessions-export')).toBe(true);
        expect(matches('/api/sessions/other')).toBe(true);
        expect(matches('/api/sessions')).toBe(false);
        expect(matches('/api/sessions?id=abc')).toBe(false);
        // Pages go through it so the commercial edition can send them to /login; static assets do not.
        expect(matches('/')).toBe(true);
        expect(matches('/login')).toBe(true);
        expect(matches('/_next/static/chunks/app.js')).toBe(false);
    });

    it('lets pages through in the personal edition', () => {
        expect(proxy(new NextRequest('http://127.0.0.1:3000/', { headers: { host: '127.0.0.1:3000' } })).headers.get('location')).toBeNull();
    });

    it('commercial: opens pages without signing in, giving the browser a guest cookie', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        const page = (cookie?: string) => proxy(new NextRequest('https://editor.example/?doc=7', { headers: { host: 'editor.example', ...(cookie ? { cookie } : {}) } }));
        const first = page();
        expect(first.headers.get('location')).toBeNull();
        const token = /apa_guest=([a-f0-9]{64});/.exec(first.headers.get('set-cookie') ?? '')?.[1];
        expect(token).toBeTruthy();
        // The same guest on the next visit, with a renewed expiry.
        expect(page(`apa_guest=${token}`).headers.get('set-cookie')).toContain(`apa_guest=${token};`);
        // Accounts get no guest cookie.
        expect(page('apa_session=t').headers.get('set-cookie')).toBeNull();
    });

    it('commercial: the API accepts a guest cookie but not a malformed one', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        const api = (cookie: string) => proxy(new NextRequest('https://editor.example/api/format-apa', { headers: { host: 'editor.example', cookie } }));
        expect(api(`apa_guest=${'a'.repeat(64)}`).status).toBe(200);
        expect(api('apa_guest=corto').status).toBe(401);
    });

    it('blocks cross-site mutations even on loopback', () => {
        const request = new NextRequest('http://127.0.0.1:3000/api/sessions', {
            method: 'DELETE',
            headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
        });
        expect(proxy(request).status).toBe(403);
    });
});
