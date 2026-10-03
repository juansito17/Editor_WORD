import crypto from 'node:crypto';
import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import { buildMainEditorPrompt, getMainSystemPrompt, selectPromptVariant, type AgentRole, type EditScope, type SectionInfo } from '@/lib/prompts';
import { createProvider } from '@/lib/llm';
import { findSkill } from '@/lib/skills';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import type { TaskType } from '@/lib/taskClassifier';
import { collectLegacyEditorStream } from './legacyEditorStream';
import { handleLegacyFinalBlocks } from './legacyFinalBlocksHandling';
import { handleLegacyFinalJsonParsing } from './legacyFinalJsonHandling';
import { emitLegacyFinalVerification } from './legacyFinalVerification';
import { sendLegacyFinalResponse } from './legacyFinalResponseSender';
import { runLegacyReferenceFinalGuards } from './legacyReferenceFinalGuards';
import {
    buildLegacyEditorMessages,
    buildLegacyEffectiveSystemPrompt,
    resolveLegacyGenerationThinkingBudget,
} from './legacyGenerationRuntime';
import { runLongFormExpansionPass } from './longFormRunner';
import { buildExecutionEvidenceContext } from './executionEvidenceContext';
import { buildToolExecutionEvidence, type ToolExecutionRecord } from './toolExecutionTracker';
import { toCreateProviderConfig } from './providerGeneration';

export async function runLegacyFinalGeneration(params: {
    hasDocument: boolean;
    provider: string;
    providerGenerationConfig: any;
    complexity: any;
    webContext: string;
    toolContextStr: string;
    verifyContext: string;
    doiContext: string;
    skillContext: string;
    longFormContext: string;
    longFormDraftContext: string;
    intentMessage: string;
    effectiveMessage: string;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    blocksJson: string | null;
    blocks: any[];
    agentRole: AgentRole;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    commentContext: string;
    focalIndices: Set<number>;
    documentToolContext: string;
    referenceContentContext: string;
    reviewOnly: boolean;
    planOnly: boolean;
    loopExitReason: string | null;
    toolExecutionRecords: ToolExecutionRecord[];
    executedToolNames: string[];
    referenceCorrectionResult: any;
    citationCorrectionResult: any;
    citationAuditResult: any;
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    getCurrentPendingItems: () => any[];
    recentHistory: Array<{ role: string; content: string }>;
    chatImages: any[];
    claudeCodeSessionId?: string;
    codexSessionId?: string;
    codexTextVerbosity?: string;
    aiLongFormPlan: any;
    taskType: TaskType;
    sessionId?: string;
    message: string;
    callModelForSummary: any;
    streaming: boolean;
    jsonrepair: any;
    chain: ThinkingChain;
    send: (data: object) => Promise<void>;
    info: (message: string) => void;
    warn: (...args: unknown[]) => void;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
}): Promise<'completed' | 'returned'> {
    let retryGenContext = '';
    let generationAttempt = 0;

    generationLoop: while (generationAttempt < 2) {
        generationAttempt++;
        const generationStep = addStep(params.chain, {
            phase: 'reflect',
            label: params.hasDocument ? 'Aplicando cambios al documento' : 'Redactando respuesta',
            detail: generationAttempt > 1 ? 'Reintento de generacion estructurada' : 'Construyendo la salida final',
            status: 'running',
        });
        await params.send({ reasoning_step: generationStep });

        const executedSkillNames = Array.from(new Set(params.executedToolNames.filter(name => name.startsWith('skill_'))))
            .map(name => name.replace(/^skill_/, ''));
        const pendingVerificationItems = params.getCurrentPendingItems();
        const toolExecutionEvidence = buildToolExecutionEvidence(params.toolExecutionRecords);
        const executionEvidenceContext = buildExecutionEvidenceContext({
            loopExitReason: params.loopExitReason ?? '',
            toolExecutionEvidence,
            executedToolNames: params.executedToolNames,
            pendingVerificationItems,
            hasWebContext: Boolean(params.webContext),
            hasReferenceCorrectionResult: Boolean(params.referenceCorrectionResult),
            hasCitationCorrectionResult: Boolean(params.citationCorrectionResult),
            citationAuditResult: params.citationAuditResult,
            referenceCount: params.referenceCount,
            fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
            executedSkillNames,
        });

        const prompt = buildMainEditorPrompt({
            webContext: params.webContext,
            verifyContext: params.verifyContext,
            doiContext: params.doiContext,
            skillContext: params.skillContext,
            longFormContext: params.longFormContext,
            longFormDraftContext: params.longFormDraftContext,
            intentMessage: params.intentMessage,
            effectiveMessage: params.intentMessage,
            hasDocument: params.hasDocument,
            sectionInfo: params.sectionInfo,
            editScope: params.editScope,
            blocksJson: params.blocksJson,
            blocks: params.blocks,
            agentRole: params.agentRole,
            selectionContext: params.selectionContext,
            commentContext: params.commentContext,
            focalIndices: params.focalIndices,
            documentToolContext: params.documentToolContext || undefined,
            referenceContentContext: params.referenceContentContext || undefined,
            executionEvidenceContext,
            promptVariant: selectPromptVariant(params.provider),
            toolContextLength: (params.documentToolContext ?? '').length,
            reviewOnly: params.reviewOnly,
            planOnly: params.planOnly,
            citationStyle: params.citationStyle,
            documentFormat: params.documentFormat,
        }) + retryGenContext;

        const thinkingBudget = resolveLegacyGenerationThinkingBudget({
            complexity: params.complexity,
            generationAttempt,
        });
        params.info(`[gen] attempt=${generationAttempt} provider=${params.provider} variant=${selectPromptVariant(params.provider)} complexity=${params.complexity} thinkingBudget=${thinkingBudget}`);

        const styleProfile = getCitationStyleProfile(params.citationStyle);
        const systemPrompt = isSrsFormat(normalizeDocumentFormat(params.documentFormat, params.citationStyle))
            ? getMainSystemPrompt(params.citationStyle, params.documentFormat)
            : params.citationStyle === 'ieee'
            ? `Eres un editor asistente experto en ${styleProfile.promptLabel}. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, busquedas o capacidades del sistema. Responde siempre con la informacion disponible. ${styleProfile.promptRules}\n\n## Ortografia espanola\nEscribes en espanol. Respeta estrictamente la separacion de palabras:\n- Separa SIEMPRE las palabras de los numeros con un espacio: "en 2018", "de 300", "a 5", "con 17", "recibe 2", "obtiene 4".\n- Separa SIEMPRE las comas de la palabra siguiente con un espacio.\n- NUNCA escribas palabras pegadas a digitos ni comas sin espacio posterior. Revisa cada bloque antes de emitirlo.`
            : findSkill('main_editor')?.body ?? "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, busquedas o capacidades del sistema. Responde siempre con la informacion disponible. Usa citas intratextuales parenteticas (Autor, Ano) salvo instruccion explicita del usuario en contra. Para tres o mas autores usa et al. desde la primera cita.\n\n## Ortografia espanola\nEscribes en espanol. Respeta estrictamente la separacion de palabras:\n- Separa SIEMPRE las palabras de los numeros con un espacio: \"en 2018\", \"de 300\", \"a 5\", \"con 17\", \"recibe 2\", \"obtiene 4\".\n- Separa SIEMPRE las comas de la palabra siguiente con un espacio: \"(Autor, 2020)\", \"et al., 2023\", \"(MinTIC, 2024)\".\n- NUNCA escribas palabras pegadas a digitos ni comas sin espacio posterior. Revisa cada bloque antes de emitirlo.";
        const effectiveSystemPrompt = buildLegacyEffectiveSystemPrompt({
            systemPrompt,
            provider: params.provider,
            thinkingBudget,
        });
        const llmProvider = createProvider(toCreateProviderConfig(params.providerGenerationConfig));
        const editorMessages = buildLegacyEditorMessages({ recentHistory: params.recentHistory as any, prompt });
        const focusedBlocks = params.sectionInfo ? params.sectionInfo.section : params.blocks;
        params.info(`[prompt] systemPrompt=${systemPrompt.length} prompt=${prompt.length} messages=${editorMessages.length} focusedBlocks=${focusedBlocks?.length ?? 0}`);

        let capturedClaudeSessionId: string | undefined;
        const newClaudeSessionId = crypto.randomUUID();
        const claudeSessionOptions = params.provider === 'claude-code' ? {
            resumeSessionId: params.claudeCodeSessionId,
            sessionId: params.claudeCodeSessionId ? undefined : newClaudeSessionId,
            onSessionId: (id: string) => { capturedClaudeSessionId = id; },
        } : {};
        let capturedCodexSessionId: string | undefined;
        const codexSessionOptions = params.provider === 'openai-codex' ? {
            onSessionId: (id: string) => { capturedCodexSessionId = id; },
        } : {};
        if (params.provider === 'claude-code') {
            params.info(params.claudeCodeSessionId
                ? `[claude-code] resuming session=${params.claudeCodeSessionId}`
                : `[claude-code] new session=${newClaudeSessionId}`);
        }
        if (params.provider === 'openai-codex') {
            params.info(params.codexSessionId
                ? '[openai-codex] previous response id available, but direct backend has no native resume; continuing with full-context turn'
                : '[openai-codex] starting new response session');
        }

        const messageStream = llmProvider.stream(
            effectiveSystemPrompt,
            editorMessages,
            {
                images: params.chatImages,
                thinkingBudget,
                includeThoughts: params.provider !== 'openai-codex',
                codexTextVerbosity: params.codexTextVerbosity as any,
                ...claudeSessionOptions,
                ...codexSessionOptions,
            },
        );

        const SEP = '---JSON---';
        const EXP_SEP = '---EXPLICACI\u00d3N---';
        const streamResult = await collectLegacyEditorStream({
            messageStream,
            jsonSeparator: SEP,
            send: params.send,
            info: params.info,
        });
        const { buffer, sepMatchIdx } = streamResult;
        let { sepEndIdx } = streamResult;

        const finalJsonResult = await handleLegacyFinalJsonParsing({
            buffer,
            sepMatchIdx,
            sepEndIdx,
            expSep: EXP_SEP,
            hasDocument: params.hasDocument,
            generationAttempt,
            generationStep,
            chain: params.chain,
            blocks: params.blocks,
            streaming: params.streaming,
            send: params.send,
            info: params.info,
            jsonrepair: params.jsonrepair,
        });
        sepEndIdx = finalJsonResult.sepEndIdx;
        if (finalJsonResult.action === 'retry') {
            retryGenContext = finalJsonResult.retryGenContext;
            continue generationLoop;
        }
        if (finalJsonResult.action === 'return') {
            return 'returned';
        }

        const parsed = finalJsonResult.parsed;
        const explanationOverride = finalJsonResult.explanationOverride;
        const explanation = (explanationOverride || (sepMatchIdx !== -1 ? buffer.slice(0, sepMatchIdx) : null) || parsed.explanation || 'Hecho.').trim();

        if (Array.isArray(parsed.memory_set) && parsed.memory_set.length > 0) {
            await params.send({ memory_set: parsed.memory_set });
        }

        const aiSelectedSkill: string | undefined = typeof parsed.selected_skill === 'string' && parsed.selected_skill.trim()
            ? parsed.selected_skill.trim()
            : undefined;
        const skillRouteStep = addStep(params.chain, {
            phase: 'skill_route',
            label: aiSelectedSkill ? aiSelectedSkill.replace(/_/g, ' ') : 'Editor general',
            detail: '',
            toolName: aiSelectedSkill,
            outcome: 'ok',
        });
        await params.send({ reasoning_step: { ...skillRouteStep, stepIndex: 500 } });

        const finalBlocksResult = await handleLegacyFinalBlocks({
            parsed,
            explanation,
            blocks: params.blocks,
            sectionInfo: params.sectionInfo,
            generationAttempt,
            generationStep,
            chain: params.chain,
            hasDocument: params.hasDocument,
            taskType: params.taskType,
            sessionId: params.sessionId,
            snapshotMessage: params.intentMessage || params.message || '',
            chatImages: params.chatImages,
            send: params.send,
        });
        if (finalBlocksResult.action === 'retry') {
            retryGenContext = finalBlocksResult.retryGenContext;
            continue generationLoop;
        }

        let finalBlocks = finalBlocksResult.finalBlocks;
        const opsWarnings = finalBlocksResult.opsWarnings;

        finalBlocks = await runLongFormExpansionPass({
            finalBlocks,
            plan: params.aiLongFormPlan,
            draftContext: params.longFormDraftContext,
            intentMessage: params.intentMessage,
            providerGenerationConfig: params.providerGenerationConfig,
            chatImages: params.chatImages,
            originalBlocks: params.blocks,
            send: params.send,
            warn: params.warn,
            citationStyle: params.citationStyle,
            documentFormat: params.documentFormat,
        });

        const referenceFinalGuardResult = await runLegacyReferenceFinalGuards({
            finalBlocks,
            originalBlocks: params.blocks,
            editScope: params.editScope,
            sectionInfo: params.sectionInfo,
            parsedOps: parsed?.ops,
            generationAttempt,
            generationStep,
            chain: params.chain,
            verifyContext: params.verifyContext,
            evidenceText: `${params.webContext}\n${params.toolContextStr}`,
            send: params.send,
        } as any);
        if (referenceFinalGuardResult.action === 'retry') {
            retryGenContext = referenceFinalGuardResult.retryGenContext;
            continue generationLoop;
        }

        await emitLegacyFinalVerification({
            finalBlocks,
            originalBlocks: params.blocks,
            editScope: params.editScope,
            parsedOps: parsed?.ops,
            generationStep,
            chain: params.chain,
            intentMessage: params.intentMessage,
            effectiveMessage: params.effectiveMessage,
            callModelForSummary: params.callModelForSummary,
            send: params.send,
            documentFormat: params.documentFormat,
        });
        await sendLegacyFinalResponse({
            provider: params.provider,
            parsed,
            finalBlocks,
            explanation,
            pendingVerificationItems,
            reviewOnly: params.reviewOnly,
            opsWarnings,
            send: params.send,
        });

        if (capturedClaudeSessionId) {
            await params.send({ claude_session_id: capturedClaudeSessionId });
        }
        if (capturedCodexSessionId) {
            await params.send({ codex_session_id: capturedCodexSessionId });
        }

        break generationLoop;
    }

    return 'completed';
}
