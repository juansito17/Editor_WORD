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
 * Cubre el rango completo U+0000–U+001F, más caracteres tipográficos problemáticos:
 * - BOM (U+FEFF), soft hyphen (U+00AD), zero-width spaces (U+200B–U+200D, U+FEFF),
 *   line separators (U+2028, U+2029) que son ilegales dentro de strings JSON.
 * jsonrepair no siempre los maneja correctamente en todos los contextos.
 */
export function sanitizeJsonControlChars(raw: string): string {
    let result = '';
    let inString = false;
    let escape = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const code = raw.charCodeAt(i);

        if (escape) { escape = false; result += ch; continue; }
        if (ch === '\\' && inString) { escape = true; result += ch; continue; }
        if (ch === '"') { inString = !inString; result += ch; continue; }

        if (inString) {
            // Caracteres de control ASCII (U+0000–U+001F)
            if (code < 0x20) {
                if (code === 0x0A) { result += '\\n'; continue; }
                if (code === 0x0D) { result += '\\r'; continue; }
                if (code === 0x09) { result += '\\t'; continue; }
                if (code === 0x08) { result += '\\b'; continue; }
                if (code === 0x0C) { result += '\\f'; continue; }
                // Resto de control chars (U+0000–U+001F): escapar como \uXXXX
                result += `\\u${code.toString(16).padStart(4, '0')}`;
                continue;
            }
            // Separadores de línea/párrafo (ilegales en JSON según spec)
            if (code === 0x2028) { result += '\\u2028'; continue; }
            if (code === 0x2029) { result += '\\u2029'; continue; }
            // BOM y zero-width chars que pueden infiltrarse en texto LLM
            if (code === 0xFEFF || code === 0x200B || code === 0x200C || code === 0x200D) {
                // Silenciosamente omitir estos caracteres invisibles dentro de strings
                continue;
            }
        } else {
            // Fuera de strings: eliminar BOM si aparece al principio o en medio
            if (code === 0xFEFF) continue;
        }

        result += ch;
    }
    return result;
}

/**
 * Corrige el patrón `}},` y `}}]` generado por LLMs dentro de arrays planos de objetos.
 *
 * Cuando el modelo genera un array de ops como:
 *   [{"op":"a"},{"op":"b"}},{"op":"c"}]
 *                          ^^
 * el `}}` cierra inadvertidamente tanto el objeto como el array, dejando una coma
 * o cierre de array huérfanos. Este error es recurrente en GitHub Copilot y GPT-4
 * al generar arrays de objetos planos en JSON largo.
 *
 * Estrategia: recorrer el string fuera de strings JSON y, cuando el stack de brackets
 * muestra que estamos DENTRO de un array (último open bracket es '['), colapsamos
 * `}}` a `}` salvo que el objeto interno también haya abierto un `{` extra.
 */
export function fixDoubleBraceInArrays(raw: string): string {
    // Recorrido char-by-char con estado de brackets y strings
    let result = '';
    let inString = false;
    let escape = false;
    // stack de apertura: '[' o '{'
    const stack: string[] = [];

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];

        if (escape) { escape = false; result += ch; continue; }
        if (ch === '\\' && inString) { escape = true; result += ch; continue; }
        if (ch === '"') { inString = !inString; result += ch; continue; }

        if (!inString) {
            if (ch === '{') {
                stack.push('{');
                result += ch;
                continue;
            }
            if (ch === '[') {
                stack.push('[');
                result += ch;
                continue;
            }
            if (ch === '}') {
                // Detectar doble }}: si el próximo char no-whitespace es también '}',
                // y el stack indica que estamos en un primer nivel de objeto dentro de array,
                // y ese segundo '}' cerraría el array prematuramente → omitir el segundo '}'
                if (
                    stack.length >= 2 &&
                    stack[stack.length - 1] === '{' &&
                    stack[stack.length - 2] === '['
                ) {
                    // Ver si el siguiente char significativo es '}'
                    let j = i + 1;
                    while (j < raw.length && (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\r' || raw[j] === '\n')) j++;
                    if (j < raw.length && raw[j] === '}') {
                        // es `}}`  — el segundo } cerraría el array.
                        // Emitir solo el primero (cierra el objeto) y saltar el segundo.
                        stack.pop(); // cerrar el '{'
                        result += ch; // emitir '}'
                        i = j;       // saltar el segundo '}'
                        // El stack[stack.length-1] ahora es '[' — no lo sacamos,
                        // el array sigue abierto.
                        continue;
                    }
                }
                // Cierre normal: sacar el tope del stack
                if (stack.length > 0) stack.pop();
                result += ch;
                continue;
            }
            if (ch === ']') {
                if (stack.length > 0) stack.pop();
                result += ch;
                continue;
            }
        }

        result += ch;
    }
    return result;
}

/**
 * Intenta parsear JSON con múltiples estrategias de recuperación.
 * Orden de estrategias:
 *  1. sanitize + fixDoubleBrace → JSON.parse directo
 *  2. sanitize + fixDoubleBrace → jsonrepair → JSON.parse
 *  3. rescueTruncated → sanitize + fixDoubleBrace → jsonrepair → JSON.parse
 * Lanza el error de la estrategia 1 si todo falla (es el más informativo).
 */
export function robustJsonParse(raw: string, jsonrepairFn: (s: string) => string): any {
    const preprocess = (s: string) => fixDoubleBraceInArrays(sanitizeJsonControlChars(s));
    const sanitized = preprocess(raw);

    // Estrategia 1: parse directo tras sanitize+fix (evita bugs de jsonrepair)
    let firstError: any;
    try {
        return JSON.parse(sanitized);
    } catch (e) { firstError = e; /* continuar */ }

    // Estrategia 2: jsonrepair sobre el texto ya sanitizado y con braces corregidos
    try {
        return JSON.parse(jsonrepairFn(sanitized));
    } catch { /* continuar */ }

    // Estrategia 3: rescatar JSON truncado, sanitizar+fix, reparar
    try {
        const rescued = rescueTruncatedJson(raw.slice(raw.indexOf('{')));
        return JSON.parse(jsonrepairFn(preprocess(rescued)));
    } catch { /* continuar */ }

    // Todo falló: relanzar el primer error (más representativo del JSON original)
    throw firstError;
}
