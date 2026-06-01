import { jsonrepair } from 'jsonrepair';

import type { GeminiRestModelId } from '@/lib/llm/types';
import { clampPageCount } from '@/lib/prompts';
import { APA_WORDS_PER_BODY_PAGE } from '@/lib/documentPageMetrics';

export type LongFormSubagentSection = {
    id: string;
    agentName: string;
    role: string;
    heading: string;
    targetWords: number;
    task: string;
};

export type LongFormSubagentPlan = {
    enabled: boolean;
    pages: number;
    totalWords: number;
    rationale?: string;
    sections: LongFormSubagentSection[];
};

export const DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS = 90_000;
export const DEFAULT_SUBAGENT_SECTION_MAX_RETRIES = 2;
export const DEFAULT_SUBAGENT_MAX_CONCURRENCY = 2;

export function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
    return Math.floor(numeric);
}

export function withTimeout<T>(promise: Promise<T> | T, timeoutMs: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            const timeoutError = new Error(`Timeout while executing ${label} (${timeoutMs}ms).`);
            (timeoutError as any).status = 408;
            reject(timeoutError);
        }, timeoutMs);

        Promise.resolve(promise)
            .then(value => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch(error => {
                clearTimeout(timer);
                reject(error);
            });
    });
}

export function isRetryableSubagentError(error: unknown): boolean {
    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '').toLowerCase();
    if (status === 408 || status === 429 || status === 503) return true;
    const retryableKeywords = [
        'timeout', 'aborted', 'rate limit', 'resource_exhausted', 'temporar',
        'unavailable', 'network', 'econnreset', 'etimedout',
    ];
    return retryableKeywords.some(keyword => message.includes(keyword));
}

export function rotateFallbackModels(models: GeminiRestModelId[], attemptIndex: number): GeminiRestModelId[] {
    if (models.length <= 1 || attemptIndex <= 0) return models;
    const offset = attemptIndex % models.length;
    return [...models.slice(offset), ...models.slice(0, offset)];
}

export function toPlainObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
    const trimmed = raw.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) return null;
    try {
        const parsed = JSON.parse(jsonrepair(trimmed.slice(start, end + 1)));
        return toPlainObject(parsed);
    } catch {
        return null;
    }
}

export function normalizeLongFormSubagentPlan(raw: unknown): LongFormSubagentPlan | null {
    const root = toPlainObject(raw);
    if (!root) return null;

    const enabled = Boolean(root.enabled);
    if (!enabled) return null;

    const pagesRaw = Number(root.pages);
    if (!Number.isFinite(pagesRaw) || pagesRaw <= 0) return null;
    const pages = clampPageCount(pagesRaw);
    const totalWords = clampPageCount(pages) * APA_WORDS_PER_BODY_PAGE;

    const sectionsRaw = Array.isArray(root.subagents) ? root.subagents : [];
    const sections: LongFormSubagentSection[] = sectionsRaw
        .map((item, index) => {
            const node = toPlainObject(item);
            if (!node) return null;
            const id = String(node.id ?? `subagent_${index + 1}`).trim() || `subagent_${index + 1}`;
            const agentName = String(node.agentName ?? node.name ?? `Agente ${index + 1}`).trim() || `Agente ${index + 1}`;
            const role = String(node.role ?? 'writer').trim() || 'writer';
            const heading = String(node.heading ?? node.section ?? `Sección ${index + 1}`).trim() || `Sección ${index + 1}`;
            const task = String(node.task ?? node.objective ?? '').trim();
            const targetWordsRaw = Number(node.targetWords);
            const targetWords = Number.isFinite(targetWordsRaw) && targetWordsRaw > 80
                ? Math.round(targetWordsRaw)
                : Math.round(totalWords / Math.max(1, sectionsRaw.length));

            if (!task) return null;
            return { id, agentName, role, heading, task, targetWords };
        })
        .filter((item): item is LongFormSubagentSection => Boolean(item));

    if (sections.length === 0) return null;

    const normalizedTotalWords = sections.reduce((sum, section) => sum + section.targetWords, 0);

    return {
        enabled: true,
        pages,
        totalWords: normalizedTotalWords,
        rationale: typeof root.rationale === 'string' ? root.rationale.trim() : undefined,
        sections,
    };
}
