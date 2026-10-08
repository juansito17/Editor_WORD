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


export const MEMORY_CATEGORIES: readonly MemoryCategory[] = ['preference', 'project_fact', 'feedback', 'reference_style'];

/** Normaliza la categoría que declaró el modelo; entradas antiguas o inválidas → 'preference'. */
export function normalizeMemoryCategory(value: unknown): MemoryCategory {
    return MEMORY_CATEGORIES.includes(value as MemoryCategory) ? value as MemoryCategory : 'preference';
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
        const cat = normalizeMemoryCategory(e.category);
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
