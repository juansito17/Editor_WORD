import { listVersions, restoreVersion } from '@/lib/documentVersionStore';
import { resolveDocumentPresentation } from '@/lib/modelPresentation';
import { fixMergedWordsWithCodex } from '@/lib/mergedWordsFixer';
import type { LLMProviderConfig } from '@/lib/llm/factory';
import { buildLongFormToolContext } from '@/lib/prompts';
import { normalizeDocumentFormat } from '@/lib/documentFormat';
import { loadSkills } from '@/lib/skills';
import { warn } from '@/lib/logger';
import { getToolResultLimit, packJsonItemsWithinBudget } from '@/lib/chat-edit/toolResultGuards';

type ToolCallLike = {
    args: Record<string, unknown>;
};

type SanitizeBlocksForAI = (blocks: any[]) => any[];

type SendProgress = (data: object) => Promise<void>;

export async function runPlanLongFormWritingTool(
    call: ToolCallLike,
    send: SendProgress,
    documentFormat?: unknown,
): Promise<string> {
    const requestedPages = typeof call.args.pages === 'number'
        ? call.args.pages
        : parseInt(String(call.args.pages ?? ''), 10);
    if (!Number.isFinite(requestedPages) || requestedPages <= 0) {
        return '';
    }

    const topic = typeof call.args.topic === 'string' ? call.args.topic : '';
    const context = buildLongFormToolContext({
        pages: requestedPages,
        message: topic || 'Redacción extensa solicitada por el usuario.',
        topic,
        documentFormat: normalizeDocumentFormat(documentFormat),
    });
    await send({ thought: `Planificando redacción extensa para ${Math.round(requestedPages)} página(s).` });
    return context;
}

export async function runListDocumentVersionsTool(sessionId?: string): Promise<string> {
    const normalizedSessionId = sessionId?.trim();
    if (!normalizedSessionId) return 'Error: no hay sessionId activo; no se puede consultar el historial de versiones.';
    const versions = await listVersions(normalizedSessionId);
    if (versions.length === 0) return 'No hay versiones guardadas para este documento todavía.';
    return [
        'VERSIONES RECIENTES DEL DOCUMENTO:',
        ...versions.map(version => `- id: ${version.id} | fecha: ${new Date(version.timestamp).toISOString()} | bloques: ${version.blockCount} | origen: ${version.messageSnippet}`),
        '',
        'INSTRUCCIÓN: si el usuario quiere recuperar contenido exacto de una versión anterior, usa read_version_blocks con el versionId adecuado.',
    ].join('\n');
}

export async function runReadVersionBlocksTool(
    call: ToolCallLike,
    sessionId: string | undefined,
    sanitizeBlockSrcsForAI: SanitizeBlocksForAI,
): Promise<string> {
    const normalizedSessionId = sessionId?.trim();
    if (!normalizedSessionId) return 'Error: no hay sessionId activo; no se puede leer el historial de versiones.';
    const versions = await listVersions(normalizedSessionId);
    if (versions.length === 0) return 'No hay versiones guardadas para este documento todavía.';

    const requestedVersionId = String(call.args.versionId ?? '').trim();
    const targetVersion = requestedVersionId
        ? versions.find(version => version.id === requestedVersionId)
        : versions[0];
    if (!targetVersion) return `Error: no existe una versión con id ${requestedVersionId}.`;

    const restoredBlocks = await restoreVersion(normalizedSessionId, targetVersion.id);
    if (!Array.isArray(restoredBlocks) || restoredBlocks.length === 0) {
        return `No se pudieron recuperar los bloques de la versión ${targetVersion.id}.`;
    }

    const typeFilter = String(call.args.type ?? '').trim();
    const query = String(call.args.query ?? '').trim().toLowerCase();
    const requestedLimit = Number(call.args.limit ?? 10);
    const limit = Number.isFinite(requestedLimit)
        ? Math.min(20, Math.max(1, Math.trunc(requestedLimit)))
        : 10;

    const filtered = restoredBlocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => !typeFilter || String(block?.type ?? '') === typeFilter)
        .filter(({ block }) => {
            if (!query) return true;
            return JSON.stringify(block).toLowerCase().includes(query);
        })
        .slice(0, limit)
        .map(({ block, index }) => ({ index, ...sanitizeBlockSrcsForAI([{ ...block, _index: index }])[0] }));

    if (filtered.length === 0) {
        return `La versión ${targetVersion.id} no tiene bloques que coincidan con los filtros solicitados.`;
    }

    const { included, json } = packJsonItemsWithinBudget(filtered, getToolResultLimit('read_version_blocks') - 1_000);
    const omittedIndices = filtered.slice(included.length).map(item => item.index);
    const sizeNote = omittedIndices.length > 0
        ? `⚠️ TRUNCADO POR TAMAÑO: no cupieron completos los bloques con índices [${omittedIndices.join(', ')}]. Repite read_version_blocks con un query o type más específico, o con limit menor, para leerlos.`
        : '';

    return [
        `BLOQUES RECUPERADOS DE LA VERSIÓN ${targetVersion.id}:`,
        `Fecha: ${new Date(targetVersion.timestamp).toISOString()}`,
        `Origen: ${targetVersion.messageSnippet.slice(0, 300)}`,
        `Bloques devueltos: ${included.length}`,
        ...(sizeNote ? [sizeNote] : []),
        '',
        json,
        '',
        'INSTRUCCIÓN: si el usuario pidió restaurar contenido anterior, reutiliza estos bloques o su texto exacto en lugar de reconstruirlo de memoria.',
    ].join('\n');
}

export function runAskClarificationTool(call: ToolCallLike): string {
    const question = String(call.args.question ?? '').trim();
    if (!question) return '';
    const options: string[] = Array.isArray(call.args.options) ? call.args.options.map(String) : [];
    const optionsStr = options.length > 0
        ? '\nOpciones sugeridas:\n' + options.map((option, index) => `${index + 1}. ${option}`).join('\n')
        : '';
    return [
        'ACLARACIÓN NECESARIA ANTES DE CONTINUAR:',
        question,
        optionsStr,
        '',
        'INSTRUCCIÓN: Presenta esta pregunta al usuario de forma clara y directa. No intentes responder ni editar el documento hasta recibir su respuesta. Devuelve ops: [] en tu respuesta JSON.',
    ].filter(Boolean).join('\n');
}

export function runAddCommentsTool(call: ToolCallLike): string {
    const scope = String(call.args?.scope ?? 'general');
    return `Listo para agregar comentarios de revisión (scope: ${scope}). Incluye los comentarios en el campo new_comments[] del JSON de respuesta. Cada comentario debe tener: text (texto del comentario), blockIndices (array con los índices de los bloques a los que aplica), selection (fragmento representativo del bloque, o cadena vacía si aplica al bloque completo). Sé específico y útil en cada comentario.`;
}

export function runEditCommentsTool(call: ToolCallLike): string {
    const ids = Array.isArray(call.args?.ids) ? call.args.ids : [];
    if (ids.length === 0) return 'Error: Debes proporcionar al menos un ID de comentario para editar.';
    return `Listo para editar los comentarios con IDs: [${ids.join(', ')}]. Incluye los nuevos textos en el campo edited_comments[] del JSON de respuesta. Formato por cada item: {"id":"ID","text":"Nuevo texto"}.`;
}

export function runEditChartTool(call: ToolCallLike, blocks: any[]): string {
    const index = Number(call.args?.index);
    if (isNaN(index)) return 'Error: parámetro index numérico es requerido.';
    const block = blocks[index];
    if (!block) return `Error: El índice ${index} no corresponde a ningún bloque del documento.`;
    if (block.type !== 'Figure') return `Error: El bloque en el índice ${index} es de tipo "${block.type}", no es una "Figure" generada por el sistema.`;

    const spec = block.metadata?.chartSpec;
    if (!spec) return `Error: No se encontró la especificación original (chartSpec) en la Figura del índice ${index}. Es posible que esta imagen no haya sido generada por el sistema de gráficas.`;

    return [
        `ESPECIFICACIÓN ACTUAL PARA LA GRÁFICA EN EL ÍNDICE ${index}:`,
        JSON.stringify(spec, null, 2),
        '\nINSTRUCCIÓN DE EDICIÓN:',
        '1. Analiza los datos (data), el tipo de gráfico (chart_type) y el estilo (estilo, colores, etc.) de esta especificación.',
        '2. Realiza los cambios solicitados por el usuario sobre estos datos.',
        '3. Genera un NUEVO bloque de tipo "chart-request" con el "spec" actualizado.',
        `4. Aplica con edit_document una operación "modify" que sustituya el bloque en el índice ${index} por este nuevo "chart-request".`,
        '5. El resultado de edit_document dirá si la gráfica se regeneró o por qué falló; si falló, corrige el spec y repite el modify.',
    ].join('\n');
}

export async function runSkillTool(call: { name: string; args: Record<string, unknown> }, send: SendProgress): Promise<string> {
    const skillName = call.name.replace('skill_', '');
    const skills = loadSkills();
    const skill = skills.find(candidate => candidate.metadata.name === skillName);
    if (skill) {
        await send({ status: 'thinking', thought: `Preparando la habilidad: ${skillName}` });
        const required = (skill.metadata.requires ?? [])
            .map(name => skills.find(candidate => candidate.metadata.name === name))
            .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate) && candidate !== skill);
        return [skill, ...required]
            .map(item => `CONOCIMIENTO/INSTRUCCIONES ADICIONALES PARA LA HABILIDAD "${item.metadata.name}":\n${item.body}`)
            .join('\n\n');
    }
    return `Error: La habilidad "${skillName}" no está instalada.`;
}

export function runEditDocumentConfirmationTool(call: ToolCallLike): string {
    const rawOps = call.args?.ops;
    if (!Array.isArray(rawOps) || rawOps.length === 0) {
        return 'Error: edit_document requiere un arreglo ops con al menos una operación ejecutable.';
    }
    return `Se recibió un lote de ${rawOps.length} operaciones. Este resultado es confirmatorio, la aplicación a la RAM de tu sesión ocurre de inmediato dentro del loop principal.`;
}

export async function runFixMergedWordsTool(call: ToolCallLike, blocks: any[], providerConfig?: LLMProviderConfig): Promise<string> {
    const from = typeof call.args?.from === 'number' ? call.args.from : -1;
    const to = typeof call.args?.to === 'number' ? call.args.to : from;
    if (from < 0 || from >= (blocks?.length ?? 0)) {
        return `Error: Índice de bloque inválido: ${from}. El documento tiene ${blocks?.length ?? 0} bloques.`;
    }
    const endIdx = Math.min(to, (blocks?.length ?? 1) - 1);
    const targetBlocks: Array<{ index: number; type: string; text: string }> = [];
    for (let i = from; i <= endIdx; i++) {
        const block = blocks[i];
        if (block && typeof block.text === 'string') {
            targetBlocks.push({ index: i, type: block.type ?? 'unknown', text: block.text });
        }
    }
    if (targetBlocks.length === 0) {
        return `Error: No se encontraron bloques con texto entre los índices ${from} y ${endIdx}.`;
    }

    try {
        const fixResult = await fixMergedWordsWithCodex({
            blocks: targetBlocks,
            locale: resolveDocumentPresentation(blocks).locale || undefined,
            providerConfig: {
                ...(providerConfig ?? {}),
                type: 'openai-codex',
            },
            signal: AbortSignal.timeout(60_000),
        });
        let appliedCount = 0;
        const changesSummary: string[] = [];
        for (const fix of fixResult.blocks) {
            const block = blocks[fix.blockIndex];
            if (block && typeof block.text === 'string' && fix.correctedText !== block.text) {
                block.text = fix.correctedText;
                appliedCount++;
                for (const change of fix.changes) {
                    changesSummary.push(`"${change.before}" → "${change.after}"`);
                }
            }
        }
        return [
            '━━━ HERRAMIENTA: fix_merged_words ━━━',
            `Resultado: ${appliedCount > 0 ? `${appliedCount} bloque(s) corregido(s) con ${changesSummary.length} palabra(s) separada(s)` : 'No se detectaron palabras pegadas en los bloques indicados.'}`,
            changesSummary.length > 0 ? `Cambios:\n${changesSummary.map(change => `  - ${change}`).join('\n')}` : '',
            fixResult.explanation ? `Explicación: ${fixResult.explanation}` : '',
            '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
        ].filter(Boolean).join('\n');
    } catch (err: any) {
        warn(`[executeTool] fix_merged_words error: ${err?.message ?? String(err)}`);
        return `Error al corregir palabras pegadas: ${err?.message ?? String(err)}`;
    }
}
