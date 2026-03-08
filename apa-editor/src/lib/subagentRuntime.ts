import { randomUUID } from 'node:crypto';

export type LongFormRunStatus = 'running' | 'completed' | 'failed';
export type LongFormSectionStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface LongFormSectionRuntimeState {
    id: string;
    heading: string;
    role: string;
    targetWords: number;
    status: LongFormSectionStatus;
    attempts: number;
    startedAt?: number;
    endedAt?: number;
    durationMs?: number;
    modelHint?: string;
    error?: string;
}

export interface LongFormRunRecord {
    runId: string;
    createdAt: number;
    startedAt: number;
    endedAt?: number;
    status: LongFormRunStatus;
    pages: number;
    totalWords: number;
    userMessage: string;
    docTitle?: string;
    sectionOrder: string[];
    sections: Record<string, LongFormSectionRuntimeState>;
}

const runs = new Map<string, LongFormRunRecord>();

export function createLongFormRun(input: {
    pages: number;
    totalWords: number;
    userMessage: string;
    docTitle?: string;
    sections: Array<{ id: string; heading: string; role: string; targetWords: number }>;
}): LongFormRunRecord {
    const now = Date.now();
    const runId = randomUUID();
    const sections: Record<string, LongFormSectionRuntimeState> = {};

    for (const section of input.sections) {
        sections[section.id] = {
            id: section.id,
            heading: section.heading,
            role: section.role,
            targetWords: section.targetWords,
            status: 'pending',
            attempts: 0,
        };
    }

    const record: LongFormRunRecord = {
        runId,
        createdAt: now,
        startedAt: now,
        status: 'running',
        pages: input.pages,
        totalWords: input.totalWords,
        userMessage: input.userMessage,
        docTitle: input.docTitle,
        sectionOrder: input.sections.map(section => section.id),
        sections,
    };

    runs.set(runId, record);
    return cloneRun(record);
}

export function markLongFormSectionStarted(input: {
    runId: string;
    sectionId: string;
    attempt: number;
    modelHint?: string;
}): LongFormRunRecord | null {
    const record = runs.get(input.runId);
    const section = record?.sections[input.sectionId];
    if (!record || !section) return null;

    section.status = 'running';
    section.attempts = Math.max(section.attempts, input.attempt);
    section.startedAt = Date.now();
    section.error = undefined;
    section.modelHint = input.modelHint;

    return cloneRun(record);
}

export function markLongFormSectionCompleted(input: {
    runId: string;
    sectionId: string;
    attempt: number;
    durationMs: number;
}): LongFormRunRecord | null {
    const record = runs.get(input.runId);
    const section = record?.sections[input.sectionId];
    if (!record || !section) return null;

    section.status = 'completed';
    section.attempts = Math.max(section.attempts, input.attempt);
    section.endedAt = Date.now();
    section.durationMs = Math.max(0, Math.round(input.durationMs));
    section.error = undefined;

    return cloneRun(record);
}

export function markLongFormSectionFailed(input: {
    runId: string;
    sectionId: string;
    attempt: number;
    error: string;
    terminal: boolean;
}): LongFormRunRecord | null {
    const record = runs.get(input.runId);
    const section = record?.sections[input.sectionId];
    if (!record || !section) return null;

    section.attempts = Math.max(section.attempts, input.attempt);
    section.error = input.error;
    if (input.terminal) {
        section.status = 'failed';
        section.endedAt = Date.now();
    }

    return cloneRun(record);
}

export function finalizeLongFormRun(input: { runId: string; failed: boolean }): LongFormRunRecord | null {
    const record = runs.get(input.runId);
    if (!record) return null;

    record.status = input.failed ? 'failed' : 'completed';
    record.endedAt = Date.now();

    return cloneRun(record);
}

export function getLongFormRun(runId: string): LongFormRunRecord | null {
    const record = runs.get(runId);
    return record ? cloneRun(record) : null;
}

function cloneRun(record: LongFormRunRecord): LongFormRunRecord {
    return JSON.parse(JSON.stringify(record)) as LongFormRunRecord;
}
