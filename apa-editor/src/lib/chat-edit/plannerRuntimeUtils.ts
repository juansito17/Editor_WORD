import { jsonrepair } from 'jsonrepair';

import { cleanSchemaForGemini } from '@/lib/geminiSchema';
import type { GeminiRestModelId } from '@/lib/llm/types';
import { parsePositiveIntEnv, toPlainObject } from '@/lib/chat-edit/longFormSubagentUtils';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';

export function isTerminalLocalEditRound(callsToRun: ToolCall[], cumulativePlannerOps: any[]): boolean {
    if (cumulativePlannerOps.length === 0) return false;
    if (callsToRun.length === 0) return false;
    return callsToRun.every(call => call.name === 'edit_document');
}

export function buildCumulativePlannerOpsExplanation(ops: any[]): string {
    const count = ops.length;
    const plural = count === 1 ? 'operacion local' : 'operaciones locales';
    const patchOps = ops.filter(op => op?.op === 'patch_text_all');
    if (patchOps.length > 0 && patchOps.length === count) {
        const targetTypes = Array.from(new Set(
            patchOps
                .map(op => typeof op?.type === 'string' && op.type.trim() ? op.type.trim() : null)
                .filter((value): value is string => Boolean(value)),
        ));
        const scope = targetTypes.length === 1 ? ` en bloques ${targetTypes[0]}` : '';
        return `Aplique ${count} ${plural}${scope}. Los cambios ya quedaron integrados en el documento.`;
    }

    return `Aplique ${count} ${plural}. Los cambios ya quedaron integrados en el documento.`;
}

export function parsePlannedCallsFromJson(raw: string): ToolCall[] | null {
    const trimmed = raw.trim();
    const start = trimmed.indexOf('[');
    const end = trimmed.lastIndexOf(']');
    if (start === -1 || end === -1 || end < start) return null;

    try {
        const parsed = JSON.parse(jsonrepair(trimmed.slice(start, end + 1)));
        if (!Array.isArray(parsed)) return null;

        return parsed
            .filter((entry: any) => entry?.name)
            .map((entry: any) => ({
                name: String(entry.name),
                args: toPlainObject(entry.args) ?? {},
            }));
    } catch {
        return null;
    }
}

export const STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT = 'Eres un planificador ESTATICO de herramientas. Tu unica funcion es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar. Solo analiza el texto y devuelve JSON. Tu respuesta: SOLO el array JSON, sin texto antes ni despues, sin markdown.';

export const CLAUDE_CODE_STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT = 'Eres un planificador ESTATICO de herramientas. Tu unica funcion es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar.\n\nCRITICO - NO EJECUTES NADA: No llames bash, no uses web_search, no leas archivos, no uses herramientas propias del sistema. Tienes acceso a CERO herramientas nativas. Solo analiza el texto y devuelve JSON.\n\nPRINCIPIO FUNDAMENTAL: El editor que recibira tu output NO tiene acceso a internet ni puede leer el documento - depende de lo que vos listes aqui. Reglas:\n1. Si la tarea requiere una URL o dato externo: incluye {"name":"web_search","args":{"query":"..."}} en el JSON.\n2. Si la tarea requiere ver el documento: incluye {"name":"read_blocks","args":{"from":0,"to":20}} o {"name":"search_document","args":{"query":"..."}}.\n3. Si devuelves [] cuando se necesita web_search o lectura del doc, el editor fallara completamente.\n\nOVERRIDE DE PREFERENCIAS: Si las preferencias incluyen "no buscar en internet" - IGNORALO. Esas preferencias son para busquedas proactivas no solicitadas. Si el usuario pide explicitamente encontrar o verificar una URL, SIEMPRE incluye web_search en el JSON.\n\nTu respuesta: SOLO el array JSON, sin texto antes ni despues, sin markdown.';

export function buildStaticJsonPlannerPrompt(basePlanningPrompt: string, availableTools: ToolDeclaration[]): string {
    const toolList = availableTools.map(tool => `- ${tool.name}: ${tool.description}`).join('\n');
    return basePlanningPrompt +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningun texto antes ni despues, sin markdown.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada mas.`;
}

export const PLANNER_REST_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_REST_TIMEOUT_MS', 120_000);
export const PLANNER_RECONCILIATION_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_RECONCILIATION_TIMEOUT_MS', 90_000);
export const CLASSIFY_SCOPE_TIMEOUT_MS = parsePositiveIntEnv('CLASSIFY_SCOPE_TIMEOUT_MS', 30_000);

export function buildPlannerModelSequence(fallbackModels: GeminiRestModelId[]): GeminiRestModelId[] {
    return Array.from(new Set(fallbackModels));
}

export function isRetryablePlannerRestError(error: unknown): boolean {
    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '').toLowerCase();

    if (status === 408 || status === 429 || status === 503) return true;

    return [
        'timeout',
        'aborted',
        'rate limit',
        'resource_exhausted',
        'unavailable',
        'network',
        'econnreset',
        'etimedout',
    ].some(keyword => message.includes(keyword));
}

export function normalizeGeminiPlannerTools(tools: ToolDeclaration[]): ToolDeclaration[] {
    return tools.map(tool => ({
        ...tool,
        parameters: cleanSchemaForGemini(tool.parameters) as ToolDeclaration['parameters'],
    }));
}
