import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Modules that only run on the server (they use `node:async_hooks`, the database or the server's
 * API keys). A browser bundle that reaches one of them fails to build, so no "use client" module
 * may import them, directly or through other modules (type-only imports are erased and allowed).
 */
const SERVER_ONLY = ['src/lib/auth/owner.ts', 'src/lib/billing/meter.ts', 'src/lib/db/client.ts'];

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'];

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full);
        return EXTENSIONS.includes(path.extname(name)) ? [full] : [];
    });
}

function resolveImport(from: string, specifier: string): string | null {
    let base: string;
    if (specifier.startsWith('@/')) base = path.join(SRC, specifier.slice(2));
    else if (specifier.startsWith('.')) base = path.resolve(path.dirname(from), specifier);
    else return null;
    for (const candidate of [base, ...EXTENSIONS.map(ext => base + ext), ...EXTENSIONS.map(ext => path.join(base, `index${ext}`))]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
}

/** Runtime imports of a module: `import … from`, `export … from`, bare `import '…'` and `import('…')`. */
export function runtimeImports(source: string): string[] {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const specifiers: string[] = [];
    const statement = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*['"]([^'"]+)['"]/g;
    for (const match of code.matchAll(statement)) {
        if (match[2]) continue;
        const clause = match[3].trim();
        const named = clause.match(/^\{([\s\S]*)\}$/);
        if (named && named[1].split(',').map(part => part.trim()).filter(Boolean).every(part => part.startsWith('type '))) continue;
        specifiers.push(match[4]);
    }
    for (const match of code.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) specifiers.push(match[1]);
    // `import('x')` loads a module; `import('x').Name` (other than `.then`) only names a type.
    for (const match of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)(\.\s*(\w+))?/g)) {
        if (match[3] && match[3] !== 'then') continue;
        specifiers.push(match[1]);
    }
    return specifiers;
}

function isClientModule(source: string): boolean {
    return /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(source);
}

describe('client/server boundary', () => {
    it('reads runtime imports and skips type-only ones', () => {
        const source = [
            "import type { A } from './a';",
            "import { type B, type C } from './b';",
            "import { d, type E } from './d';",
            "export { f } from './f';",
            "import './side-effect';",
            "const lazy = () => import('./lazy');",
            "type T = import('./only-a-type').T;",
            "import('./then').then(module => module);",
        ].join('\n');
        expect(runtimeImports(source)).toEqual(['./d', './f', './side-effect', './lazy', './then']);
    });

    it('no "use client" module reaches a server-only module', () => {
        const serverOnly = new Set(SERVER_ONLY.map(file => path.join(ROOT, file)));
        const files = sourceFiles(SRC);
        const cache = new Map<string, string[]>();
        const importsOf = (file: string) => {
            let list = cache.get(file);
            if (!list) {
                list = runtimeImports(readFileSync(file, 'utf8')).map(spec => resolveImport(file, spec)).filter((value): value is string => !!value);
                cache.set(file, list);
            }
            return list;
        };

        // One example chain per module that imports a server-only one from the browser's graph.
        const violations = new Map<string, string>();
        for (const entry of files.filter(file => isClientModule(readFileSync(file, 'utf8')))) {
            // Breadth-first, keeping the parent of each module to print the chain.
            const parent = new Map<string, string | null>([[entry, null]]);
            const queue = [entry];
            while (queue.length) {
                const current = queue.shift()!;
                for (const next of importsOf(current)) {
                    if (serverOnly.has(next)) {
                        const edge = `${current} → ${next}`;
                        if (violations.has(edge)) continue;
                        const chain = [next];
                        for (let node: string | null = current; node; node = parent.get(node) ?? null) chain.unshift(node);
                        violations.set(edge, chain.map(file => path.relative(ROOT, file).replace(/\\/g, '/')).join(' → '));
                    } else if (!parent.has(next)) {
                        parent.set(next, current);
                        queue.push(next);
                    }
                }
            }
        }
        expect([...violations.values()]).toEqual([]);
    });
});
