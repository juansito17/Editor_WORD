/**
 * editVerifier.ts
 * Verificación AI post-edición para detectar errores semánticos que el verificador
 * estructural (verifyGeneratedBlocks) no puede detectar.
 *
 * Inspirado en el patrón VerificationAgent de Claude Code:
 * un agente independiente que verifica el trabajo del editor desde una perspectiva adversarial.
 *
 * Se ejecuta de forma fire-and-forget (no bloquea la respuesta principal).
 * Solo se activa para ediciones de alto riesgo:
 *   - editScope === 'references'
 *   - ops.length > 5
 *
 * Activar con variable de entorno: ENABLE_AI_VERIFICATION=true
 */

import type { EditScope } from '@/lib/prompts';

export interface EditVerificationIssue {
    severity: 'error' | 'warning';
    description: string;
    suggestion?: string;
}

export interface EditVerificationResult {
    passed: boolean;
    issues: EditVerificationIssue[];
    checkedAt: number;
}

/** Extrae los bloques que fueron modificados comparando original vs final */
function extractChangedBlocks(
    originalBlocks: any[],
    finalBlocks: any[],
    maxDiff = 15,
): { index: number; before: any; after: any }[] {
    const changes: { index: number; before: any; after: any }[] = [];
    const len = Math.max(originalBlocks.length, finalBlocks.length);

    for (let i = 0; i < len && changes.length < maxDiff; i++) {
        const before = originalBlocks[i];
        const after = finalBlocks[i];
        if (JSON.stringify(before) !== JSON.stringify(after)) {
            changes.push({ index: i, before: before ?? null, after: after ?? null });
        }
    }
    return changes;
}

/**
 * Verifica semánticamente una edición de alto riesgo.
 *
 * @param params Parámetros de la edición
 * @param callModel Función para llamar al modelo (ya configurada en el request handler)
 * @returns Resultado de verificación con issues detectados
 */
export async function verifyEditWithAi(params: {
    originalBlocks: any[];
    finalBlocks: any[];
    userMessage: string;
    editScope: EditScope;
    opCount: number;
    callModel: (systemPrompt: string, prompt: string) => Promise<string>;
    timeoutMs?: number;
}): Promise<EditVerificationResult> {
    const { originalBlocks, finalBlocks, userMessage, editScope, opCount, callModel, timeoutMs = 5000 } = params;

    const changedBlocks = extractChangedBlocks(originalBlocks, finalBlocks);
    if (changedBlocks.length === 0) {
        return { passed: true, issues: [], checkedAt: Date.now() };
    }

    const diffSummary = changedBlocks.map(c => {
        const beforeText = c.before ? JSON.stringify(c.before).slice(0, 200) : '(bloque eliminado)';
        const afterText = c.after ? JSON.stringify(c.after).slice(0, 200) : '(bloque eliminado)';
        return `[Bloque ${c.index}]\nANTES: ${beforeText}\nDESPUÉS: ${afterText}`;
    }).join('\n\n');

    const systemPrompt = `Eres un auditor de calidad de ediciones de documentos académicos APA 7.
Tu tarea es revisar los cambios realizados y detectar errores semánticos, de contenido o de formato APA 7 que el editor pudo haber introducido.
Responde ÚNICAMENTE con JSON válido (sin texto adicional ni markdown).
Formato: {"passed": true/false, "issues": [{"severity": "error"|"warning", "description": "...", "suggestion": "..."}]}
Si no hay problemas: {"passed": true, "issues": []}`;

    const scopeContext = editScope !== 'full'
        ? `La edición se realizó sobre la sección "${editScope}".`
        : `La edición fue sobre el documento completo (${opCount} operaciones).`;

    const prompt = `Instrucción del usuario: "${userMessage.slice(0, 200)}"
${scopeContext}

CAMBIOS REALIZADOS (diff de bloques):
${diffSummary}

Verifica:
1. ¿Las referencias están en orden alfabético APA 7?
2. ¿Los autores tienen el formato correcto (Apellido, N.)?
3. ¿Los títulos usan sentence case (no Title Case)?
4. ¿El DOI/URL tiene el formato correcto?
5. ¿El contenido modificado cumple la intención del usuario?
6. ¿Hay información inventada o incorrecta?

Responde solo con JSON.`;

    try {
        const raw = await Promise.race([
            callModel(systemPrompt, prompt),
            new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
        ]);

        // Extraer JSON de la respuesta
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            return { passed: true, issues: [], checkedAt: Date.now() };
        }

        const parsed = JSON.parse(jsonMatch[0]);
        return {
            passed: Boolean(parsed.passed),
            issues: Array.isArray(parsed.issues) ? parsed.issues : [],
            checkedAt: Date.now(),
        };
    } catch {
        // En caso de error, asumimos que pasó (fail-open para no bloquear al usuario)
        return { passed: true, issues: [], checkedAt: Date.now() };
    }
}

/**
 * Determina si una edición debe ser verificada.
 * Activo por defecto. Desactivar con DISABLE_AI_VERIFICATION=true.
 *
 * Activa cuando:
 * - editScope es 'references', 'introduction', 'conclusion' o 'abstract'
 * - o hay 3 o más operaciones (cualquier scope)
 */
export function shouldVerifyEdit(editScope: EditScope, opCount: number): boolean {
    if (process.env.DISABLE_AI_VERIFICATION === 'true') return false;
    const sensitiveScopes: EditScope[] = ['references', 'introduction', 'conclusion', 'abstract'];
    return sensitiveScopes.includes(editScope) || opCount >= 3;
}
