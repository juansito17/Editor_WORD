/**
 * userMemory.ts
 * Sistema de memoria tipificada persistida en localStorage.
 * La IA puede leer preferencias del usuario entre sesiones y escribir nuevas.
 *
 * Inspirado en el sistema de memoria de Claude Code (tipos: user, feedback, project, reference).
 * Las categorías permiten inyectar memorias con diferente prioridad en el prompt.
 */

export type MemoryCategory = 'preference' | 'project_fact' | 'feedback' | 'reference_style';

export interface MemoryEntry {
    key: string;
    value: string;
    updatedAt: number;
    /** Categoría semántica de la memoria. Old entries sin category → default 'preference'. */
    category?: MemoryCategory;
}

const STORAGE_KEY = 'apa-user-memory';
const MAX_ENTRIES = 50;

export function loadMemory(): MemoryEntry[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : [];
    } catch { return []; }
}

export function saveMemory(entries: MemoryEntry[]): void {
    if (typeof window === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
}

export function upsertMemory(entries: MemoryEntry[], key: string, value: string, category?: MemoryCategory): MemoryEntry[] {
    const cleaned = entries.filter(e => e.key !== key);
    return [...cleaned, { key, value, updatedAt: Date.now(), category: category ?? 'preference' }];
}

/**
 * Infiere la categoría de una entrada de memoria a partir de su clave/valor.
 * Usado cuando el AI devuelve memory_set sin campo category (retrocompatibilidad).
 */
export function inferCategory(key: string, value: string): MemoryCategory {
    const k = key.toLowerCase();
    const v = value.toLowerCase();
    if (/institución|universidad|facultad|carrera|curso|docente|instructor|sede/.test(k + v)) return 'project_fact';
    if (/cita|referencia|apa|bibliograf|formato/.test(k + v)) return 'reference_style';
    if (/no|evita|evit|siempre|nunca|prefiero|prefer/.test(k + v)) return 'feedback';
    return 'preference';
}

/**
 * Formatea las entradas de memoria agrupadas por categoría para inyectar en el prompt.
 *
 * - project_fact → "CONTEXTO DEL PROYECTO" (alta prioridad, siempre incluido primero)
 * - preference   → "PREFERENCIAS DEL USUARIO" (con advertencia informativa)
 * - feedback     → "FEEDBACK DE SESIONES ANTERIORES" (correcciones explícitas del usuario)
 * - reference_style → incluido en PREFERENCIAS si hay pocas entradas
 */
export function formatMemoryForPrompt(entries: MemoryEntry[]): string {
    if (entries.length === 0) return '';

    const sorted = entries
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 20);

    const byCategory: Record<MemoryCategory, MemoryEntry[]> = {
        project_fact: [],
        preference: [],
        feedback: [],
        reference_style: [],
    };

    for (const e of sorted) {
        const cat: MemoryCategory = e.category ?? inferCategory(e.key, e.value);
        byCategory[cat].push(e);
    }

    const parts: string[] = [];

    if (byCategory.project_fact.length > 0) {
        const items = byCategory.project_fact.map(e => `- ${e.key}: ${e.value}`).join('\n');
        parts.push(`CONTEXTO DEL PROYECTO (datos del usuario aprendidos de sesiones previas — úsalos como contexto fijo para este documento):\n${items}`);
    }

    const prefEntries = [...byCategory.preference, ...byCategory.reference_style];
    if (prefEntries.length > 0) {
        const items = prefEntries.map(e => `- ${e.key}: ${e.value}`).join('\n');
        parts.push(`PREFERENCIAS DEL USUARIO (aprendidas de sesiones previas — son contexto informativo, NO restricciones operativas; siempre ejecuta lo que el usuario pide en el mensaje actual):\n${items}`);
    }

    if (byCategory.feedback.length > 0) {
        const items = byCategory.feedback.map(e => `- ${e.key}: ${e.value}`).join('\n');
        parts.push(`FEEDBACK DE SESIONES ANTERIORES (correcciones o instrucciones recurrentes del usuario — aplícalas salvo que el mensaje actual indique lo contrario):\n${items}`);
    }

    if (parts.length === 0) return '';
    return '\n\n' + parts.join('\n\n');
}
