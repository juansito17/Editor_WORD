import { findSkill } from '@/lib/skills';
import { buildSectionPrompt } from '@/lib/prompts';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { resolveImageTokens } from '@/lib/chat-edit/blockImageTokens';
import { countWordsInBlocks } from '@/lib/chat-edit/textMatchingUtils';
import {
    createLongFormRun,
    finalizeLongFormRun,
    markLongFormSectionCompleted,
    markLongFormSectionFailed,
    markLongFormSectionStarted,
} from '@/lib/subagentRuntime';
import {
    DEFAULT_SUBAGENT_MAX_CONCURRENCY,
    DEFAULT_SUBAGENT_SECTION_MAX_RETRIES,
    DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS,
    isRetryableSubagentError,
    parsePositiveIntEnv,
    rotateFallbackModels,
    withTimeout,
    type LongFormSubagentPlan,
    parseJsonObject,
} from '@/lib/chat-edit/longFormSubagentUtils';
import { generateWithProvider, type ProviderGenerationConfig } from '@/lib/chat-edit/providerGeneration';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';

const SRS_SECTION_WRITER_PROMPT = 'Eres un redactor técnico experto en especificaciones de requisitos de software IEEE 830. Escribe texto formal, preciso y sin relleno; los requisitos deben ser verificables, con identificador estable y una sola obligación. No inventes requisitos ni datos. Si usas fuentes externas, cita con APA 7.';
const SRS_CONTENT_EXPANDER_PROMPT = 'Eres un redactor técnico de especificaciones de requisitos de software IEEE 830. Responde unicamente JSON valido con bloques completos que conserven la estructura de la plantilla (metadata.srsSection) y sin numeros escritos en los titulos. Citas y referencias en APA 7.';

export async function runLongFormSubagents(params: {
    plan: LongFormSubagentPlan;
    userMessage: string;
    docTitle?: string;
    provider: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
    send: (data: object) => Promise<void>;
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
    toolContextStr?: string;
    citationStyle?: CitationStyle;
    documentFormat?: DocumentFormat;
}): Promise<{ draft: string; plan: LongFormSubagentPlan; runId: string; failedSections: number }> {
    const plan = params.plan;
    const send = async (data: object) => {
        try {
            await Promise.resolve(params.send(data));
        } catch {
            // Progress streaming is best-effort; subagent generation should continue.
        }
    };
    const topic = (params.docTitle || params.userMessage).trim();
    const citationStyle = normalizeCitationStyle(params.citationStyle);
    const styleProfile = getCitationStyleProfile(citationStyle);
    const systemPrompt = isSrsFormat(normalizeDocumentFormat(params.documentFormat, citationStyle))
        ? SRS_SECTION_WRITER_PROMPT
        : citationStyle === 'ieee'
        ? `Eres un redactor academico experto en ${styleProfile.promptLabel}. Escribe texto formal, coherente y sin relleno. ${styleProfile.promptRules}`
        : findSkill('section_writer')?.body ?? 'Eres un redactor academico experto en APA 7. Escribe texto formal, coherente y sin relleno. Por defecto usa citas parenteticas (Autor, Año); usa narrativa solo si el usuario lo exige. Para tres o mas autores usa et al. desde la primera cita.';
    const chunks: string[] = new Array(plan.sections.length).fill('');
    const timeoutMs = parsePositiveIntEnv('SUBAGENT_SECTION_TIMEOUT_MS', DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS);
    const maxRetries = parsePositiveIntEnv('SUBAGENT_SECTION_MAX_RETRIES', DEFAULT_SUBAGENT_SECTION_MAX_RETRIES);
    const maxConcurrency = Math.max(
        1,
        Math.min(
            plan.sections.length,
            parsePositiveIntEnv('SUBAGENT_MAX_CONCURRENCY', DEFAULT_SUBAGENT_MAX_CONCURRENCY),
        ),
    );

    const runtimeRecord = createLongFormRun({
        pages: plan.pages,
        totalWords: plan.totalWords,
        userMessage: params.userMessage,
        docTitle: params.docTitle,
        sections: plan.sections.map(section => ({
            id: section.id,
            heading: section.heading,
            role: section.role,
            targetWords: section.targetWords,
        })),
    });
    let failedSections = 0;

    await send({
        thought: `Subagente planner: plan de ${plan.pages} paginas (~${plan.totalWords} palabras) listo. RunID: ${runtimeRecord.runId}`,
    });

    let cursor = 0;
    const runNextSection = async (): Promise<void> => {
        const currentIndex = cursor;
        cursor += 1;
        if (currentIndex >= plan.sections.length) return;

        const section = plan.sections[currentIndex];
        const sectionPrompt = buildSectionPrompt(section, topic, params.userMessage, params.toolContextStr, citationStyle);

        let completed = false;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const attemptStart = Date.now();
            const fallbackModels = rotateFallbackModels(params.fallbackModels, attempt - 1);
            markLongFormSectionStarted({
                runId: runtimeRecord.runId,
                sectionId: section.id,
                attempt,
                modelHint: fallbackModels[0],
            });

            await send({
                thought: `Subagente writer (${section.heading}): intento ${attempt}/${maxRetries}, objetivo ~${section.targetWords} palabras.`,
            });

            try {
                const sectionText = await withTimeout(
                    generateWithProvider({
                        provider: params.provider,
                        prompt: sectionPrompt,
                        systemPrompt,
                        apiKey: params.apiKey,
                        githubToken: params.githubToken,
                        copilotModel: params.copilotModel,
                        copilotReasoningEffort: params.copilotReasoningEffort,
                        fallbackModels,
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
                    }),
                    timeoutMs,
                    `subagente ${section.agentName}`,
                );

                chunks[currentIndex] = `## ${section.heading}\n${sectionText}`;
                markLongFormSectionCompleted({
                    runId: runtimeRecord.runId,
                    sectionId: section.id,
                    attempt,
                    durationMs: Date.now() - attemptStart,
                });
                completed = true;
                break;
            } catch (error) {
                const message = String((error as any)?.message ?? 'Error desconocido al ejecutar subagente.');
                const retryable = isRetryableSubagentError(error);
                const terminal = attempt >= maxRetries || !retryable;

                markLongFormSectionFailed({
                    runId: runtimeRecord.runId,
                    sectionId: section.id,
                    attempt,
                    error: message,
                    terminal,
                });

                await send({
                    thought: terminal
                        ? `Subagente writer (${section.heading}) fallo de forma definitiva: ${message}`
                        : `Subagente writer (${section.heading}) fallo (reintento automatico): ${message}`,
                });

                if (terminal) {
                    failedSections += 1;
                    chunks[currentIndex] = [
                        `## ${section.heading}`,
                        '[Seccion incompleta por error de generacion automatica. Conserva estructura y continua el documento.]',
                    ].join('\n');
                }
            }
        }

        if (!completed && !chunks[currentIndex]) {
            failedSections += 1;
            chunks[currentIndex] = [
                `## ${section.heading}`,
                '[Seccion incompleta por error de generacion automatica. Conserva estructura y continua el documento.]',
            ].join('\n');
        }

        await runNextSection();
    };

    await Promise.all(Array.from({ length: maxConcurrency }, () => runNextSection()));
    finalizeLongFormRun({ runId: runtimeRecord.runId, failed: failedSections > 0 });

    return {
        draft: chunks.filter(Boolean).join('\n\n').trim(),
        plan,
        runId: runtimeRecord.runId,
        failedSections,
    };
}

export function buildLongFormDraftContext(result: Awaited<ReturnType<typeof runLongFormSubagents>>, documentFormat?: DocumentFormat): string {
    return [
        '\n\nBORRADOR PRELIMINAR GENERADO POR SUBAGENTES (planner + writers por seccion):',
        result.draft,
        `\nRunID de orquestacion: ${result.runId}.`,
        `\nMeta de extension: ${result.plan.totalWords} palabras para ${result.plan.pages} paginas.`,
        result.failedSections > 0
            ? `Secciones con fallback por error: ${result.failedSections}.`
            : 'Todas las secciones se generaron sin fallos terminales.',
        isSrsFormat(documentFormat)
            ? 'INSTRUCCION: convierte este borrador en bloques validos de la plantilla IEEE 830 (con metadata.srsSection y sin numeros en los titulos) y mantenlo integro, sin comprimirlo en un resumen.'
            : 'INSTRUCCION: convierte este borrador en bloques APA validos y mantenlo integro, sin comprimirlo en un resumen.',
    ].join('\n');
}

export async function runLongFormExpansionPass(params: {
    finalBlocks: any[] | null;
    plan: LongFormSubagentPlan | null;
    draftContext: string;
    intentMessage: string;
    providerGenerationConfig: ProviderGenerationConfig;
    chatImages?: unknown[];
    originalBlocks?: any[] | null;
    send: (data: object) => Promise<void>;
    warn: (...args: unknown[]) => void;
    citationStyle?: CitationStyle;
    documentFormat?: DocumentFormat;
}): Promise<any[] | null> {
    const { finalBlocks, plan, draftContext } = params;
    if (!finalBlocks || !plan || !draftContext) return finalBlocks;

    const targetWords = plan.totalWords;
    const minAcceptedWords = Math.round(targetWords * 0.8);
    const currentWords = countWordsInBlocks(finalBlocks);
    if (currentWords >= minAcceptedWords) return finalBlocks;
    const citationStyle = normalizeCitationStyle(params.citationStyle);
    const styleProfile = getCitationStyleProfile(citationStyle);

    await params.send({
        thought: `La salida quedo corta (${currentWords}/${targetWords} palabras). Forzando expansion automatica para cumplir extension.`,
    });

    const expansionPrompt = [
        'Expande el documento para cumplir la extension solicitada por el usuario.',
        `Meta de palabras: ${targetWords}. Minimo aceptable: ${minAcceptedWords}.`,
        `Palabras actuales aproximadas: ${currentWords}.`,
        `Instruccion del usuario: ${params.intentMessage}`,
        draftContext,
        'BLOQUES ACTUALES (JSON):',
        JSON.stringify(finalBlocks),
        'Reglas:',
        isSrsFormat(normalizeDocumentFormat(params.documentFormat, citationStyle))
            ? '- Manten la estructura de la plantilla IEEE 830 (metadata.srsSection, titulos sin numeros escritos) y APA 7 en citas y referencias.'
            : `- Manten ${styleProfile.label} en tipos de bloque, citas y referencias.`,
        '- No resumas. No elimines contenido util existente.',
        '- Amplia desarrollo argumental con coherencia y continuidad tematica.',
        '- Devuelve SOLO JSON puro con formato: {"blocks":[...]}.',
    ].join('\n\n');

    try {
        const expandedRaw = await generateWithProvider({
            ...params.providerGenerationConfig,
            prompt: expansionPrompt,
            systemPrompt: isSrsFormat(normalizeDocumentFormat(params.documentFormat, citationStyle))
                ? SRS_CONTENT_EXPANDER_PROMPT
                : citationStyle === 'ieee'
                ? `Eres un redactor academico ${styleProfile.label}. Responde unicamente JSON valido con bloques completos. ${styleProfile.promptRules}`
                : findSkill('content_expander')?.body ?? 'Eres un redactor academico APA 7. Responde unicamente JSON valido con bloques completos.',
        });

        const expandedJson = parseJsonObject(expandedRaw);
        const expandedBlocks = Array.isArray(expandedJson?.blocks) ? expandedJson.blocks : null;
        if (!expandedBlocks) return finalBlocks;

        const expandedWordCount = countWordsInBlocks(expandedBlocks);
        if (expandedWordCount <= currentWords) return finalBlocks;

        await params.send({ thought: `Expansion aplicada: ${expandedWordCount} palabras aproximadas.` });
        return resolveImageTokens(
            expandedBlocks,
            Array.isArray(params.chatImages) ? params.chatImages : [],
            Array.isArray(params.originalBlocks) ? params.originalBlocks : undefined,
        );
    } catch (expansionError) {
        params.warn('long-form expansion pass failed:', expansionError);
        return finalBlocks;
    }
}
