import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, isLoopbackHost, proxy } from '../src/proxy';

describe('API proxy protection', () => {
    afterEach(() => { delete process.env.APA_EDITOR_API_TOKEN; });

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

    it('covers every API route except /api/sessions, which guards itself', () => {
        const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
        expect(matches('/api/images')).toBe(true);
        expect(matches('/api/chat-edit')).toBe(true);
        expect(matches('/api/sessions-export')).toBe(true);
        expect(matches('/api/sessions/other')).toBe(true);
        expect(matches('/api/sessions')).toBe(false);
        expect(matches('/api/sessions?id=abc')).toBe(false);
        expect(matches('/')).toBe(false);
    });

    it('blocks cross-site mutations even on loopback', () => {
        const request = new NextRequest('http://127.0.0.1:3000/api/sessions', {
            method: 'DELETE',
            headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
        });
        expect(proxy(request).status).toBe(403);
    });
});
