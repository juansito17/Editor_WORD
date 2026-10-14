/**
 * The folder's own .gitignore files, so what the author keeps out of the repository
 * (builds, local data, private notes) also stays out of what the agent reads.
 * Used by the browser before zipping and by the server for ZIPs uploaded directly.
 */

interface IgnoreRule {
    /** Folder of the .gitignore that declared it, relative to the root ('' for the root). */
    base: string;
    regex: RegExp;
    negate: boolean;
    directoryOnly: boolean;
}

function globSource(pattern: string): string {
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];
        if (char === '*' && pattern[i + 1] === '*') {
            const before = i === 0 || pattern[i - 1] === '/';
            const after = pattern[i + 2] === '/' || i + 2 === pattern.length;
            if (before && after) {
                // "**/" matches zero or more folders; a trailing "**" matches everything inside.
                source += pattern[i + 2] === '/' ? '(?:.*/)?' : '.*';
                i += pattern[i + 2] === '/' ? 2 : 1;
                continue;
            }
            source += '[^/]*';
            i += 1;
        } else if (char === '*') source += '[^/]*';
        else if (char === '?') source += '[^/]';
        else if (char === '[') {
            const end = pattern.indexOf(']', i + 1);
            if (end === -1) { source += '\\['; continue; }
            const body = pattern.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\');
            source += `[${body}]`;
            i = end;
        } else if (char === '\\' && i + 1 < pattern.length) {
            source += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            i += 1;
        } else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return source;
}

export function parseGitignore(content: string, base = ''): IgnoreRule[] {
    const rules: IgnoreRule[] = [];
    for (const raw of content.split(/\r?\n/)) {
        let line = raw.replace(/(?<!\\)\s+$/, '');
        if (!line || line.startsWith('#')) continue;
        const negate = line.startsWith('!');
        if (negate) line = line.slice(1);
        else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
        const directoryOnly = line.endsWith('/');
        if (directoryOnly) line = line.slice(0, -1);
        if (!line) continue;
        // A slash at the start or in the middle anchors the pattern to the .gitignore's folder.
        const anchored = line.includes('/');
        if (line.startsWith('/')) line = line.slice(1);
        const body = globSource(line);
        rules.push({ base, negate, directoryOnly, regex: new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`) });
    }
    return rules;
}

/**
 * Builds the matcher from every .gitignore of the folder (path → content). Deeper files
 * win over shallower ones; a file inside an ignored folder stays ignored, as in git.
 */
export function createIgnoreMatcher(gitignores: Array<{ path: string; content: string }>): (path: string) => boolean {
    const rules = gitignores
        .map(({ path, content }) => ({ base: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', content }))
        .sort((a, b) => a.base.split('/').filter(Boolean).length - b.base.split('/').filter(Boolean).length)
        .flatMap(({ base, content }) => parseGitignore(content, base));
    if (!rules.length) return () => false;
    const decide = (path: string, directory: boolean): boolean => {
        let ignored = false;
        for (const rule of rules) {
            if (rule.directoryOnly && !directory) continue;
            if (rule.base && !path.startsWith(`${rule.base}/`)) continue;
            const relative = rule.base ? path.slice(rule.base.length + 1) : path;
            if (rule.regex.test(relative)) ignored = !rule.negate;
        }
        return ignored;
    };
    const cache = new Map<string, boolean>();
    return (path: string) => {
        const segments = path.split('/');
        for (let depth = 1; depth < segments.length; depth++) {
            const folder = segments.slice(0, depth).join('/');
            if (!cache.has(folder)) cache.set(folder, decide(folder, true));
            if (cache.get(folder)) return true;
        }
        return decide(path, false);
    };
}
