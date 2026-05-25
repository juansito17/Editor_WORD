export function shouldContinueReferenceBatch(params: {
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    loopCount: number;
    dynamicMaxLoops: number;
}): boolean {
    return params.referenceCount > 0
        && params.fetchedReferenceEndIndex > 0
        && params.fetchedReferenceEndIndex < params.referenceCount
        && params.loopCount < params.dynamicMaxLoops - 1;
}

export function shouldContinueForReferenceCorrection(params: {
    referenceCorrectionRequested: boolean;
    fetchedReferenceEndIndex: number;
    referenceCount: number;
    referenceCorrectionDone: boolean;
    loopCount: number;
    dynamicMaxLoops: number;
}): boolean {
    return params.referenceCorrectionRequested
        && params.fetchedReferenceEndIndex >= params.referenceCount
        && !params.referenceCorrectionDone
        && params.loopCount < params.dynamicMaxLoops - 1;
}

export function shouldContinueForCitationValidation(params: {
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionDone: boolean;
    auditInTextCitationRequested: boolean;
    citationAuditDone: boolean;
    referenceCorrectionRequested: boolean;
    referenceCorrectionDone: boolean;
    loopCount: number;
    dynamicMaxLoops: number;
}): boolean {
    return params.inTextCitationValidationRequested
        && (
            (params.correctInTextCitationRequested && !params.citationCorrectionDone)
            || (params.auditInTextCitationRequested && !params.citationAuditDone)
        )
        && (!params.referenceCorrectionRequested || params.referenceCorrectionDone)
        && params.loopCount < params.dynamicMaxLoops - 1;
}

export function resolveNoProgressState(params: {
    noProgressMsg: string | null | undefined;
    consecutiveEmptyRounds: number;
    maxConsecutiveEmptyRounds: number;
}): {
    consecutiveEmptyRounds: number;
    shouldStop: boolean;
    guardReason: 'no-progress' | 'no-progress-warning' | null;
} {
    if (!params.noProgressMsg) {
        return {
            consecutiveEmptyRounds: 0,
            shouldStop: false,
            guardReason: null,
        };
    }

    const nextConsecutiveEmptyRounds = params.consecutiveEmptyRounds + 1;
    const shouldStop = nextConsecutiveEmptyRounds >= params.maxConsecutiveEmptyRounds;
    return {
        consecutiveEmptyRounds: nextConsecutiveEmptyRounds,
        shouldStop,
        guardReason: shouldStop ? 'no-progress' : 'no-progress-warning',
    };
}

export function resolveCitationCorrectionRetry(params: {
    citationAuditResult: {
        unmatchedCitations?: number;
        issues?: unknown[];
    } | null | undefined;
    correctInTextCitationRequested: boolean;
    citationCorrectionDone: boolean;
    citationCorrectionRetries: number;
    maxCitationCorrectionRetries: number;
    loopCount: number;
    dynamicMaxLoops: number;
}): {
    auditFoundIssues: boolean;
    issueCount: number;
    correctionStillNeeded: boolean;
    reCorrectionNeeded: boolean;
    shouldContinue: boolean;
    retryLimitReached: boolean;
} {
    const issueCount = params.citationAuditResult
        ? (params.citationAuditResult.unmatchedCitations ?? params.citationAuditResult.issues?.length ?? 0)
        : 0;
    const auditFoundIssues = issueCount > 0;
    const correctionStillNeeded = params.correctInTextCitationRequested
        && !params.citationCorrectionDone
        && auditFoundIssues;
    const reCorrectionNeeded = params.correctInTextCitationRequested
        && params.citationCorrectionDone
        && auditFoundIssues
        && params.citationCorrectionRetries < params.maxCitationCorrectionRetries;

    return {
        auditFoundIssues,
        issueCount,
        correctionStillNeeded,
        reCorrectionNeeded,
        shouldContinue: (correctionStillNeeded || reCorrectionNeeded)
            && params.loopCount < params.dynamicMaxLoops - 1,
        retryLimitReached: reCorrectionNeeded
            && params.citationCorrectionRetries >= params.maxCitationCorrectionRetries,
    };
}
