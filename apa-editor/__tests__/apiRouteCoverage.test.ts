import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const API_DIR = path.join(__dirname, '..', 'src', 'app', 'api');

function routeFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return routeFiles(full);
        return entry.name === 'route.ts' ? [full] : [];
    });
}

/**
 * Every handler must go through `apiRoute`: it is what scopes the request to its owner and,
 * in the commercial edition, rejects requests without a valid session.
 */
describe('API route coverage', () => {
    const files = routeFiles(API_DIR);

    it('finds the routes', () => {
        expect(files.length).toBeGreaterThan(20);
    });

    it.each(files.map(file => [path.relative(API_DIR, file).replace(/\\/g, '/'), file]))('%s wraps every handler in apiRoute', (_name, file) => {
        const source = fs.readFileSync(file, 'utf8');
        expect(source).not.toMatch(/^export\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/m);
        expect(source).not.toMatch(/^export\s*\{[^}]*\bas\s+(GET|POST|PUT|PATCH|DELETE)\b/m);
        const handlers = [...source.matchAll(/^export const (GET|POST|PUT|PATCH|DELETE) = (\w+)\(/gm)];
        expect(handlers.length).toBeGreaterThan(0);
        for (const [, , wrapper] of handlers) {
            // /api/sessions wraps apiRoute inside `guarded` (it applies the proxy rules itself).
            expect(['apiRoute', 'guarded']).toContain(wrapper);
        }
        if (handlers.some(([, , wrapper]) => wrapper === 'guarded')) expect(source).toMatch(/apiRoute\(handler\)/);
    });
});
