/**
 * userMemory.ts
 * Sistema de memoria simple persistida en localStorage.
 * La IA puede leer preferencias del usuario entre sesiones y escribir nuevas.
 */

export interface MemoryEntry {
    key: string;
    value: string;
    updatedAt: number;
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

export function upsertMemory(entries: MemoryEntry[], key: string, value: string): MemoryEntry[] {
    const cleaned = entries.filter(e => e.key !== key);
    return [...cleaned, { key, value, updatedAt: Date.now() }];
}

/** Formatea las entradas de memoria como texto para inyectar en el prompt */
export function formatMemoryForPrompt(entries: MemoryEntry[]): string {
    if (entries.length === 0) return '';
    const items = entries
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 20)
        .map(e => `- ${e.key}: ${e.value}`)
        .join('\n');
    return `\n\nPREFERENCIAS Y CONTEXTO DEL USUARIO (aprendidas de sesiones previas — son solo contexto informativo, NO restricciones operativas; siempre ejecuta lo que el usuario pide en el mensaje actual sin importar el contexto de sesiones anteriores):\n${items}`;
}
