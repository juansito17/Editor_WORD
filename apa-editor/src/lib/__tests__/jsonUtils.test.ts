/**
 * Tests para jsonUtils.ts
 * Cubre: sanitizeJsonControlChars, rescueTruncatedJson, extractJsonObject, stripCodeFences
 */
import { describe, it, expect } from 'vitest';
import {
    sanitizeJsonControlChars,
    rescueTruncatedJson,
    extractJsonObject,
    stripCodeFences,
} from '@/lib/jsonUtils';

// ── sanitizeJsonControlChars ──────────────────────────────────────────────────

describe('sanitizeJsonControlChars', () => {
    it('escapa newlines literales dentro de strings', () => {
        const input = '{"text":"línea 1\nlínea 2"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"línea 1\\nlínea 2"}');
        expect(() => JSON.parse(result)).not.toThrow();
    });

    it('escapa carriage returns dentro de strings', () => {
        const input = '{"text":"valor\r\notro"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"valor\\r\\notro"}');
        expect(() => JSON.parse(result)).not.toThrow();
    });

    it('escapa tabs literales dentro de strings', () => {
        const input = '{"text":"col1\tcol2"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"col1\\tcol2"}');
        expect(() => JSON.parse(result)).not.toThrow();
    });

    it('preserva secuencias de escape ya existentes (\\n, \\t)', () => {
        const input = '{"text":"línea 1\\nlínea 2\\ttab"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"línea 1\\nlínea 2\\ttab"}');
    });

    it('no altera newlines fuera de strings (entre claves)', () => {
        const input = '{\n  "key": "value"\n}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{\n  "key": "value"\n}');
        expect(() => JSON.parse(result)).not.toThrow();
    });

    it('maneja tabla markdown en texto con newlines literales', () => {
        // Simula el caso real: AI embebe newlines literales en el field "text" de una tabla
        const input = '{"text":"| A | B |\n|---|---|\n| 1 | 2 |"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"| A | B |\\n|---|---|\\n| 1 | 2 |"}');
        const parsed = JSON.parse(result);
        expect(parsed.text).toBe('| A | B |\n|---|---|\n| 1 | 2 |');
    });

    it('maneja múltiples strings con newlines en un array de ops', () => {
        const input = '{"ops":[{"search":"a\nb","replace":"c\nd"}]}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"ops":[{"search":"a\\nb","replace":"c\\nd"}]}');
        expect(() => JSON.parse(result)).not.toThrow();
    });

    it('no modifica string vacío', () => {
        expect(sanitizeJsonControlChars('')).toBe('');
    });

    it('no modifica JSON sin strings', () => {
        const input = '{"n":42,"b":true,"arr":[1,2,3]}';
        expect(sanitizeJsonControlChars(input)).toBe(input);
    });

    it('maneja string con comilla escapada seguida de newline', () => {
        const input = '{"text":"dijo \\"hola\\"\\ny fue"}';
        const result = sanitizeJsonControlChars(input);
        expect(result).toBe('{"text":"dijo \\"hola\\"\\ny fue"}');
    });

    it('maneja string que termina al final del input sin cerrar (JSON malformado)', () => {
        // String sin cerrar: el resto del input va dentro del string
        const input = '{"text":"sin cerrar\nnueva línea';
        const result = sanitizeJsonControlChars(input);
        // Los newlines dentro del string (aunque sin cerrar) deben escaparse
        expect(result).toBe('{"text":"sin cerrar\\nnueva línea');
    });
});

// ── rescueTruncatedJson ───────────────────────────────────────────────────────

describe('rescueTruncatedJson', () => {
    it('cierra objeto truncado simple', () => {
        const input = '{"key":"valor truncado';
        const result = rescueTruncatedJson(input);
        expect(result).toBe('{"key":"valor truncado"}');
    });

    it('cierra array truncado dentro de objeto', () => {
        const input = '{"ops":[{"op":"patch_text","index":1';
        const result = rescueTruncatedJson(input);
        expect(result).toContain(']}');
        expect(result.endsWith('}')).toBe(true);
    });

    it('cierra anidamiento profundo', () => {
        const input = '{"a":{"b":{"c":[1,2';
        const result = rescueTruncatedJson(input);
        expect(result).toBe('{"a":{"b":{"c":[1,2]}}}');
    });

    it('no modifica JSON completo', () => {
        const input = '{"key":"valor"}';
        expect(rescueTruncatedJson(input)).toBe('{"key":"valor"}');
    });

    it('cierra string abierta y brackets', () => {
        const input = '{"text":"valor sin cerrar';
        const result = rescueTruncatedJson(input);
        expect(result).toBe('{"text":"valor sin cerrar"}');
    });
});

// ── extractJsonObject ─────────────────────────────────────────────────────────

describe('extractJsonObject', () => {
    it('extrae JSON de respuesta con texto previo', () => {
        const input = 'Aquí va el JSON:\n{"ops":[]}';
        expect(extractJsonObject(input)).toBe('{"ops":[]}');
    });

    it('elimina code fences ```json', () => {
        const input = '```json\n{"ops":[]}\n```';
        expect(extractJsonObject(input)).toBe('{"ops":[]}');
    });

    it('elimina code fences ```', () => {
        const input = '```\n{"ops":[]}\n```';
        expect(extractJsonObject(input)).toBe('{"ops":[]}');
    });

    it('lanza error si no hay JSON', () => {
        expect(() => extractJsonObject('solo texto sin llaves')).toThrow();
    });

    it('extrae primer { hasta último }', () => {
        const input = 'texto {"a":1} más texto {"b":2} fin';
        expect(extractJsonObject(input)).toBe('{"a":1} más texto {"b":2}');
    });
});

// ── stripCodeFences ───────────────────────────────────────────────────────────

describe('stripCodeFences', () => {
    it('elimina ```json al inicio y ``` al final', () => {
        expect(stripCodeFences('```json\nhola\n```')).toBe('hola');
    });

    it('elimina ``` sin lenguaje', () => {
        expect(stripCodeFences('```\nhola\n```')).toBe('hola');
    });

    it('no modifica texto sin fences', () => {
        expect(stripCodeFences('hola mundo')).toBe('hola mundo');
    });

    it('elimina espacios y saltos externos', () => {
        expect(stripCodeFences('  hola  ')).toBe('hola');
    });
});
