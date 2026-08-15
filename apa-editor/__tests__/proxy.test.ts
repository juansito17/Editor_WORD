import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { isLoopbackHost, proxy } from '../src/proxy';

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

    it('blocks cross-site mutations even on loopback', () => {
        const request = new NextRequest('http://127.0.0.1:3000/api/sessions', {
            method: 'DELETE',
            headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
        });
        expect(proxy(request).status).toBe(403);
    });
});
