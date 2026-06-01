import { warn } from '@/lib/logger';
import { findSkill } from '@/lib/skills';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import {
    normalizeLongFormSubagentPlan,
    parseJsonObject,
    type LongFormSubagentPlan,
} from '@/lib/chat-edit/longFormSubagentUtils';
import { APA_WORDS_PER_BODY_PAGE } from '@/lib/documentPageMetrics';
import { generateWithProvider } from '@/lib/chat-edit/providerGeneration';

export async function inferLongFormSubagentPlanWithAi(params: {
    userMessage: string;
    docTitle?: string;
    provider: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexTextVerbosity?: 'low' | 'medium' | 'high';
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    codexNativeWebSearchAllowedDomains?: string[];
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    signal?: AbortSignal;
}): Promise<LongFormSubagentPlan | null> {
    const plannerSkill = findSkill('longform_planner');
    const plannerInstructions = plannerSkill?.body ?? [
        'Eres un planner de subagentes para redaccion academica.',
        'Tu tarea:',
        '1) Detectar si el usuario pidio explicitamente escribir una cantidad de paginas/cuartillas/pages en el mensaje actual.',
        '2) Si NO lo pidio, responde JSON con enabled=false.',
        '3) Si SI lo pidio, responde JSON con enabled=true, pages (numero), rationale y subagents.',
        '4) En subagents, crea agentes con: id, agentName, role, heading, task, targetWords.',
        'Reglas:',
        '- No inventes fuentes ni datos verificables.',
        '- No asumas tareas de referencias/citas salvo que el mensaje actual lo pida explicitamente.',
        `- targetWords debe sumar una extension coherente con pages usando ~${APA_WORDS_PER_BODY_PAGE} palabras de cuerpo por pagina APA.`,
        '- Responde SOLO JSON sin markdown.',
        'Formato JSON:',
        '{"enabled":true|false,"pages":5,"rationale":"...","subagents":[{"id":"...","agentName":"...","role":"writer","heading":"...","task":"...","targetWords":500}]}',
    ].join('\n');

    const prompt = [
        plannerInstructions,
        `Mensaje del usuario: ${params.userMessage}`,
        `Titulo/contexto del documento: ${params.docTitle || 'N/A'}`,
    ].join('\n');

    const systemPrompt = plannerSkill?.metadata.system ?? 'Devuelve exclusivamente JSON valido para orquestacion de subagentes.';

    try {
        const raw = await generateWithProvider({
            provider: params.provider,
            prompt,
            systemPrompt,
            apiKey: params.apiKey,
            githubToken: params.githubToken,
            copilotModel: params.copilotModel,
            copilotReasoningEffort: params.copilotReasoningEffort,
            fallbackModels: params.fallbackModels,
            cliFallbackToApiEnabled: params.cliFallbackToApiEnabled,
            claudeCodePath: params.claudeCodePath,
            claudeCodeModel: params.claudeCodeModel,
            zaiModels: params.zaiModels,
            codexToken: params.codexToken,
            codexModel: params.codexModel,
            codexReasoningEffort: params.codexReasoningEffort,
            codexTextVerbosity: params.codexTextVerbosity,
            codexNativeWebSearchEnabled: params.codexNativeWebSearchEnabled,
            codexNativeWebSearchMode: params.codexNativeWebSearchMode,
            codexNativeWebSearchAllowedDomains: params.codexNativeWebSearchAllowedDomains,
            codexNativeWebSearchContextSize: params.codexNativeWebSearchContextSize,
            ollamaBaseUrl: params.ollamaBaseUrl,
            ollamaModelId: params.ollamaModelId,
            deepseekModel: params.deepseekModel,
            signal: params.signal,
        });

        const parsed = parseJsonObject(raw);
        return normalizeLongFormSubagentPlan(parsed);
    } catch (error) {
        warn('inferLongFormSubagentPlanWithAi failed:', error);
        return null;
    }
}
