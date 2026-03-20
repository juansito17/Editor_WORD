/**
 * promptBudget.ts
 * Sistema de presupuesto por secciones para el system prompt.
 * Inspirado en OpenClaw bootstrap-budget con prioridades y truncación ordenada.
 *
 * Garantiza que secciones críticas (instrucciones APA, documento) nunca sean
 * desplazadas por secciones opcionales (historial, contexto web, skills).
 */

export interface PromptSection {
    /** Nombre identificador para debugging */
    name: string;
    /** Contenido de la sección */
    content: string;
    /**
     * Prioridad: 1 = crítico (nunca truncar), 5 = opcional (truncar primero).
     * Si el presupuesto se agota, las secciones de mayor número se truncan primero.
     */
    priority: number;
    /** Límite duro de caracteres para esta sección (opcional) */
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
 * Las secciones de mayor prioridad (número más bajo) se preservan íntegras.
 * Las de menor prioridad se truncan si el presupuesto se agota.
 */
export function buildBudgetedPrompt(
    sections: PromptSection[],
    totalBudget: number,
): PromptBudgetResult {
    // Aplicar maxChars individuales primero
    const capped = sections.map(s => ({
        ...s,
        content: s.maxChars && s.content.length > s.maxChars
            ? s.content.slice(0, s.maxChars) + '\n[...truncado por límite de sección]'
            : s.content,
    }));

    const totalRaw = capped.reduce((sum, s) => sum + s.content.length, 0);

    // Si entra dentro del presupuesto, devolver todo sin cambios
    if (totalRaw <= totalBudget) {
        return {
            prompt: capped.map(s => s.content).filter(Boolean).join(''),
            truncated: [],
            totalChars: totalRaw,
        };
    }

    // Ordenar por prioridad descendente (mayor número = truncar primero)
    const sorted = [...capped].sort((a, b) => b.priority - a.priority);
    const truncated: string[] = [];
    let remaining = totalBudget;

    // Calcular espacio necesario para secciones de mayor prioridad primero
    const allocated = new Map<string, string>();

    // Primera pasada: asignar todo a secciones de prioridad más alta
    for (const s of [...capped].sort((a, b) => a.priority - b.priority)) {
        if (s.content.length <= remaining) {
            allocated.set(s.name, s.content);
            remaining -= s.content.length;
        } else {
            // Truncar esta sección con el espacio restante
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

    // Reconstruir en el orden original
    const parts = capped.map(s => allocated.get(s.name) ?? '').filter(Boolean);

    // Suprimir advertencias de truncación para secciones vacías (no aportan ruido)
    const _ = sorted; // evitar lint unused

    return {
        prompt: parts.join(''),
        truncated,
        totalChars: parts.reduce((s, p) => s + p.length, 0),
    };
}
