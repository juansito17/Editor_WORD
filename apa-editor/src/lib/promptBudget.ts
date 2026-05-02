/**
 * promptBudget.ts
 * Sistema de presupuesto por secciones para el system prompt.
 */

export interface PromptSection {
    /** Nombre identificador para debugging */
    name: string;
    /** Contenido de la seccion */
    content: string;
    /**
     * Prioridad: 1 = critico (nunca truncar), 5 = opcional (truncar primero).
     */
    priority: number;
    /** Limite duro de caracteres para esta seccion (opcional) */
    maxChars?: number;
}

export interface PromptBudgetResult {
    /** Prompt final ensamblado */
    prompt: string;
    /** Nombres de secciones que fueron truncadas */
    truncated: string[];
    /** Total de caracteres del prompt resultante */
    totalChars: number;
}

/**
 * Ensambla un prompt respetando un presupuesto total de caracteres.
 * Las secciones de mayor prioridad (numero mas bajo) se preservan primero.
 */
export function buildBudgetedPrompt(
    sections: PromptSection[],
    totalBudget: number,
): PromptBudgetResult {
    const budget = Number.isFinite(totalBudget) ? totalBudget : Number.MAX_SAFE_INTEGER;

    const capped = sections.map(s => {
        const content = String(s.content ?? '');
        return {
            ...s,
            content: s.maxChars && content.length > s.maxChars
                ? content.slice(0, s.maxChars) + '\n[...truncado por limite de seccion]'
                : content,
        };
    });

    const totalRaw = capped.reduce((sum, s) => sum + s.content.length, 0);

    if (totalRaw <= budget) {
        return {
            prompt: capped.map(s => s.content).filter(Boolean).join(''),
            truncated: [],
            totalChars: totalRaw,
        };
    }

    const truncated: string[] = [];
    let remaining = budget;
    const allocated = new Map<string, string>();

    for (const s of [...capped].sort((a, b) => a.priority - b.priority)) {
        if (s.content.length <= remaining) {
            allocated.set(s.name, s.content);
            remaining -= s.content.length;
        } else {
            if (remaining > 100) {
                allocated.set(s.name, s.content.slice(0, remaining - 40) + '\n[...truncado por presupuesto]');
                truncated.push(s.name);
            } else {
                allocated.set(s.name, '');
                truncated.push(s.name);
            }
            remaining = 0;
        }
    }

    const parts = capped.map(s => allocated.get(s.name) ?? '').filter(Boolean);

    return {
        prompt: parts.join(''),
        truncated,
        totalChars: parts.reduce((s, p) => s + p.length, 0),
    };
}
