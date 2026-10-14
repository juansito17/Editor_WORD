/**
 * Credentials written inside files (keys, tokens, passwords). The browser flags the files
 * before upload so the user decides; the server hides the values whenever the agent reads
 * a file, so they never reach the AI provider even if the file was kept.
 */

export interface SecretMatch {
    kind: string;
    line: number;
    /** Offsets of the secret value inside the text. */
    start: number;
    end: number;
}

const PATTERNS: Array<{ kind: string; regex: RegExp; group?: number }> = [
    { kind: 'clave privada', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
    { kind: 'clave de AWS', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
    { kind: 'token de GitHub', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
    { kind: 'clave de API de IA', regex: /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{24,}/g },
    { kind: 'clave de Google', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { kind: 'token de Slack', regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
    { kind: 'clave de Stripe', regex: /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}/g },
    { kind: 'token JWT', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
    { kind: 'contraseña en una URL de conexión', regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"]+:([^\s@/'"]{4,})@/gi, group: 1 },
    {
        kind: 'contraseña o clave asignada',
        regex: /\b(?:password|passwd|pwd|contrase(?:ñ|n)a|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s]{8,})["']/gi,
        group: 1,
    },
];

/** Values that are clearly examples, not real credentials. */
function isPlaceholder(value: string): boolean {
    return /^(?:x+|\*+|\.+|<.*>|\$\{.*\}|\{\{.*\}\}|%.*%|(?:your|tu|my|mi|example|ejemplo|changeme|change_me|placeholder|dummy|test|password|contraseña|secret|xxx)[\w-]*)$/i.test(value)
        || /^process\.env|^os\.environ|^env\(/i.test(value);
}

export function findSecrets(text: string): SecretMatch[] {
    const matches: SecretMatch[] = [];
    for (const { kind, regex, group } of PATTERNS) {
        regex.lastIndex = 0;
        for (let match = regex.exec(text); match; match = regex.exec(text)) {
            const value = group ? match[group] : match[0];
            if (!value || isPlaceholder(value)) continue;
            const start = match.index + (group ? match[0].indexOf(value) : 0);
            if (matches.some(m => start < m.end && m.start < start + value.length)) continue;
            matches.push({ kind, start, end: start + value.length, line: text.slice(0, start).split('\n').length });
        }
    }
    return matches.sort((a, b) => a.start - b.start);
}

export const SECRET_PLACEHOLDER = '[credencial oculta]';

/** The text with every detected credential replaced by a placeholder. */
export function redactSecrets(text: string): { text: string; count: number } {
    const matches = findSecrets(text);
    if (!matches.length) return { text, count: 0 };
    let out = '';
    let cursor = 0;
    for (const match of matches) {
        // A multi-line key keeps its line breaks so line numbers stay valid.
        out += text.slice(cursor, match.start) + SECRET_PLACEHOLDER + '\n'.repeat((text.slice(match.start, match.end).match(/\n/g) ?? []).length);
        cursor = match.end;
    }
    return { text: out + text.slice(cursor), count: matches.length };
}
