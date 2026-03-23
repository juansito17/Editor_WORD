/**
 * jsonUtils.ts — Utilidades de parsing y reparación de JSON para respuestas de LLM.
 */

export function stripCodeFences(value: string): string {
    return value
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
}

export function extractJsonObject(raw: string): string {
    const cleaned = stripCodeFences(raw);
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) {
        throw new Error('La respuesta del modelo no contiene un objeto JSON completo.');
    }
    return cleaned.slice(start, end + 1);
}

/**
 * Intenta rescatar un JSON truncado (ej: cortado a mitad de una URL por un 429).
 * Cierra strings abiertas y balancea los brackets { [ que no se cerraron.
 */
export function rescueTruncatedJson(raw: string): string {
    const stack: string[] = [];
    let inString = false;
    let escape = false;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (escape) { escape = false; continue; }
        if (ch === '\\' && inString) { escape = true; continue; }
        if (ch === '"') { inString = !inString; continue; }
        if (!inString) {
            if (ch === '{') stack.push('}');
            else if (ch === '[') stack.push(']');
            else if ((ch === '}' || ch === ']') && stack.length > 0) stack.pop();
        }
    }

    let result = raw;
    if (inString) result += '"';
    result += stack.reverse().join('');
    return result;
}

/**
 * Escapa caracteres de control raw (newlines, tabs, etc.) dentro de strings JSON.
 * Necesario cuando la IA embebe \n literales en valores de string en lugar de \\n.
 * jsonrepair no siempre los maneja correctamente en todos los contextos.
 */
export function sanitizeJsonControlChars(raw: string): string {
    let result = '';
    let inString = false;
    let escape = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (escape) { escape = false; result += ch; continue; }
        if (ch === '\\' && inString) { escape = true; result += ch; continue; }
        if (ch === '"') { inString = !inString; result += ch; continue; }
        if (inString) {
            if (ch === '\n') { result += '\\n'; continue; }
            if (ch === '\r') { result += '\\r'; continue; }
            if (ch === '\t') { result += '\\t'; continue; }
        }
        result += ch;
    }
    return result;
}
