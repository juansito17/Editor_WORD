import { appendLegacySystemContext } from './toolExecutionTracker';
import {
    resolveCitationCorrectionRetry,
    resolveNoProgressState,
    shouldContinueForCitationValidation,
    shouldContinueForReferenceCorrection,
} from './legacyLoopContinuation';
import type { EditScope, SectionInfo } from '@/lib/prompts';

export type LegacyPostExecutionContinuationResult = {
    action: 'continue' | 'break' | 'next';
    loopExitReason?: string;
    toolContextStr: string;
    consecutiveEmptyRounds: number;
    loopCount: number;
    editScope: EditScope;
    sectionInfo: SectionInfo | null;
    citationCorrectionRetries: number;
    citationCorrectionResult: unknown;
};

export async function resolveLegacyPostExecutionContinuation(params: {
    referenceCorrectionRequested: boolean;
    fetchedReferenceEndIndex: number;
    referenceCount: number;
    referenceCorrectionResult: unknown;
    loopCount: number;
    dynamicMaxLoops: number;
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionResult: unknown;
    auditInTextCitationRequested: boolean;
    citationAuditResult: any;
    consecutiveEmptyRounds: number;
    maxConsecutiveEmptyRounds: number;
    checkNoProgressWarning: (state: any) => string | null;
    loopDetectionState: unknown;
    toolContextStr: string;
    send: (data: object) => Promise<void>;
    parentheticalCitationResult: unknown;
    citationCorrectionRetries: number;
    maxCitationCorrectionRetries: number;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    executedAny: boolean;
    callsToRun: any[];
    cumulativePlannerOps: unknown[];
    isTerminalLocalEditRound: (calls: any[], ops: any[]) => boolean;
    info: (...args: unknown[]) => void;
}): Promise<LegacyPostExecutionContinuationResult> {
    let {
        consecutiveEmptyRounds,
        toolContextStr,
        citationCorrectionRetries,
        citationCorrectionResult,
        sectionInfo,
        editScope,
    } = params;

    if (shouldContinueForReferenceCorrection({
        referenceCorrectionRequested: params.referenceCorrectionRequested,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        referenceCount: params.referenceCount,
        referenceCorrectionDone: Boolean(params.referenceCorrectionResult),
        loopCount: params.loopCount,
        dynamicMaxLoops: params.dynamicMaxLoops,
    })) {
        params.info('[loop] Continuando para ejecutar correct_references antes de generar');
        return next({ ...params, toolContextStr, consecutiveEmptyRounds: 0, editScope, sectionInfo, citationCorrectionRetries, citationCorrectionResult });
    }

    if (shouldContinueForCitationValidation({
        inTextCitationValidationRequested: params.inTextCitationValidationRequested,
        correctInTextCitationRequested: params.correctInTextCitationRequested,
        citationCorrectionDone: Boolean(citationCorrectionResult),
        auditInTextCitationRequested: params.auditInTextCitationRequested,
        citationAuditDone: Boolean(params.citationAuditResult),
        referenceCorrectionRequested: params.referenceCorrectionRequested,
        referenceCorrectionDone: Boolean(params.referenceCorrectionResult),
        loopCount: params.loopCount,
        dynamicMaxLoops: params.dynamicMaxLoops,
    })) {
        params.info('[loop] Continuando para ejecutar herramientas de citas intratextuales antes de generar');
        return next({ ...params, toolContextStr, consecutiveEmptyRounds: 0, editScope, sectionInfo, citationCorrectionRetries, citationCorrectionResult });
    }

    const noProgressMsg = params.checkNoProgressWarning(params.loopDetectionState);
    const noProgressState = resolveNoProgressState({
        noProgressMsg,
        consecutiveEmptyRounds,
        maxConsecutiveEmptyRounds: params.maxConsecutiveEmptyRounds,
    });
    consecutiveEmptyRounds = noProgressState.consecutiveEmptyRounds;
    if (noProgressMsg && noProgressState.guardReason) {
        if (noProgressState.shouldStop) {
            await params.send({ thought: noProgressMsg });
            toolContextStr = appendLegacySystemContext({
                toolContextStr,
                message: noProgressMsg,
                guardReason: noProgressState.guardReason,
            });
            return {
                action: 'break',
                loopExitReason: 'no_progress',
                toolContextStr,
                consecutiveEmptyRounds,
                loopCount: params.loopCount,
                editScope,
                sectionInfo,
                citationCorrectionRetries,
                citationCorrectionResult,
            };
        }
        toolContextStr = appendLegacySystemContext({
            toolContextStr,
            message: noProgressMsg,
            guardReason: noProgressState.guardReason,
        });
    }

    if (citationCorrectionResult || params.citationAuditResult || params.referenceCorrectionResult || params.parentheticalCitationResult) {
        const citationRetry = resolveCitationCorrectionRetry({
            citationAuditResult: params.citationAuditResult,
            correctInTextCitationRequested: params.correctInTextCitationRequested,
            citationCorrectionDone: Boolean(citationCorrectionResult),
            citationCorrectionRetries,
            maxCitationCorrectionRetries: params.maxCitationCorrectionRetries,
            loopCount: params.loopCount,
            dynamicMaxLoops: params.dynamicMaxLoops,
        });
        if (citationRetry.shouldContinue) {
            if (citationRetry.auditFoundIssues && sectionInfo && editScope !== 'full') {
                params.info(`[scope] Expandiendo editScope de "${editScope}" a "full" por ${citationRetry.issueCount} citas huerfanas (en-loop)`);
                editScope = 'full';
                sectionInfo = null;
            }
            if (citationRetry.reCorrectionNeeded) {
                citationCorrectionRetries++;
                citationCorrectionResult = null;
                params.info(`[loop] Auditoria encontro ${citationRetry.issueCount} issues post-correccion - reintentando correct_in_text_citations (intento ${citationCorrectionRetries}/${params.maxCitationCorrectionRetries})`);
            } else {
                params.info('[loop] Auditoria encontro issues - continuando para ejecutar correct_in_text_citations');
            }
            return next({ ...params, toolContextStr, consecutiveEmptyRounds: 0, editScope, sectionInfo, citationCorrectionRetries, citationCorrectionResult });
        }
        if (citationRetry.retryLimitReached) {
            params.info(`[loop] Se alcanzo el limite de ${params.maxCitationCorrectionRetries} reintentos de correccion - generando con issues pendientes`);
        }
        return {
            action: 'break',
            loopExitReason: 'specialized_tool_result',
            toolContextStr,
            consecutiveEmptyRounds,
            loopCount: params.loopCount,
            editScope,
            sectionInfo,
            citationCorrectionRetries,
            citationCorrectionResult,
        };
    }

    if (!params.executedAny) {
        return {
            action: 'break',
            loopExitReason: 'no_tools_executed',
            toolContextStr,
            consecutiveEmptyRounds,
            loopCount: params.loopCount,
            editScope,
            sectionInfo,
            citationCorrectionRetries,
            citationCorrectionResult,
        };
    }

    if (params.isTerminalLocalEditRound(params.callsToRun, params.cumulativePlannerOps)) {
        return {
            action: 'break',
            loopExitReason: 'local_edit_applied',
            toolContextStr,
            consecutiveEmptyRounds,
            loopCount: params.loopCount,
            editScope,
            sectionInfo,
            citationCorrectionRetries,
            citationCorrectionResult,
        };
    }

    const inspectionOnly = params.callsToRun.every(call =>
        call.name === 'read_blocks' || call.name === 'search_document'
    );
    if (inspectionOnly && params.loopCount < params.dynamicMaxLoops - 1) {
        return next({ ...params, toolContextStr, consecutiveEmptyRounds, editScope, sectionInfo, citationCorrectionRetries, citationCorrectionResult });
    }

    return next({ ...params, toolContextStr, consecutiveEmptyRounds, editScope, sectionInfo, citationCorrectionRetries, citationCorrectionResult });
}

function next(params: {
    toolContextStr: string;
    consecutiveEmptyRounds: number;
    loopCount: number;
    editScope: EditScope;
    sectionInfo: SectionInfo | null;
    citationCorrectionRetries: number;
    citationCorrectionResult: unknown;
}): LegacyPostExecutionContinuationResult {
    return {
        action: 'continue',
        toolContextStr: params.toolContextStr,
        consecutiveEmptyRounds: params.consecutiveEmptyRounds,
        loopCount: params.loopCount + 1,
        editScope: params.editScope,
        sectionInfo: params.sectionInfo,
        citationCorrectionRetries: params.citationCorrectionRetries,
        citationCorrectionResult: params.citationCorrectionResult,
    };
}
