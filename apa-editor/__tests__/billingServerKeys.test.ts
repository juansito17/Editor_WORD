import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SERVER_KEY_NAMES } from '../src/lib/billing/meter';

/**
 * In the commercial edition the operator pays for every call made with the server's API keys,
 * so they are read only through src/lib/billing/meter.ts (`serverApiKey`), which checks the
 * owner's credit. A direct `process.env.GEMINI_API_KEY` elsewhere would bypass that check.
 */

const SRC = path.join(__dirname, '..', 'src');
const ALLOWED = new Set([path.join(SRC, 'lib', 'billing', 'meter.ts')]);

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
        return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });
}

describe('server API keys', () => {
    it('are read only through the billing gate', () => {
        const names = SERVER_KEY_NAMES.join('|');
        const direct = new RegExp(`process\\.env(?:\\.(?:${names})\\b|\\[\\s*['"\`](?:${names})['"\`]\\s*\\])`);
        // Building the variable name at run time (process.env[cond ? 'A' : 'B']) hides it from the check above.
        const computed = new RegExp(`process\\.env\\[[^\\]]*['"\`](?:${names})['"\`]`);
        const flagged = (text: string) => direct.test(text) || computed.test(text);
        expect(flagged('process.env.GEMINI_API_KEY')).toBe(true);
        expect(flagged("process.env['OPENAI_API_KEY']")).toBe(true);
        expect(flagged("process.env[own ? 'ZAI_API_KEY' : 'ZAI_SEARCH_API_KEY']")).toBe(true);
        expect(flagged('process.env.GEMINI_API_KEYS_EXTRA + process.env.NODE_ENV')).toBe(false);
        const offenders = sourceFiles(SRC)
            .filter(file => !ALLOWED.has(file))
            .filter(file => {
                const text = fs.readFileSync(file, 'utf8');
                return direct.test(text) || computed.test(text);
            })
            .map(file => path.relative(SRC, file));
        expect(offenders).toEqual([]);
    });
});
