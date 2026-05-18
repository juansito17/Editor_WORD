import { verifyUrls, resolveDoi, buildApaFromCrossRef, searchCrossRefByBibliographicQuery, isGeminiSearchCooldownActive } from '@/lib/referenceTools';
import { prepareHistory } from '@/lib/historyUtils';
import { warn, info } from '@/lib/logger';
import { cleanSchemaForGemini } from '@/lib/geminiSchema';
import { collectGeminiApiKeys, parseGeminiAuth } from '@/lib/geminiAuth';

/** Máximo de turnos de usuario conservados en el historial antes de resumir. */
const MAX_HISTORY_TURNS = 20;
/** Presupuesto de tokens para el historial. Si se supera, se resume la mitad más antigua. */
const HISTORY_TOKEN_BUDGET = 64_000;

import type { WebSearchModelId } from '@/lib/referenceTools';
import { GeminiCliClient } from '@/lib/gemini-cli';
import fs from 'node:fs';
import path from 'node:path';
import { buildSearchQueries, buildWebSearchContext, extractRelevantPassages, generateSearchQueries, performWebSearch, type SearchProgressEvent, type WebSearchBackend } from '../../../lib/searchService';
import { jsonrepair } from 'jsonrepair';
import { extractJsonObject, sanitizeJsonControlChars, robustJsonParse } from '@/lib/jsonUtils';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { fixMergedWordsWithCopilot, type MergedWordsFixResult } from '@/lib/mergedWordsFixer';
import { enforceParentheticalInTextCitations, findUnusedReferences } from '@/lib/citationCorrection';
import {
    createLongFormRun,
    finalizeLongFormRun,
    markLongFormSectionCompleted,
    markLongFormSectionFailed,
    markLongFormSectionStarted,
} from '@/lib/subagentRuntime';
import { snapshotVersion, listVersions, restoreVersion } from '@/lib/documentVersionStore';
import {
    createCopilotChatCompletion,
    extractCopilotToolCalls,
} from '@/lib/githubCopilot';
import { invokeClaudeCode } from '@/lib/claude-code';
import {
    createProvider,
    normalizeGeminiRestFallbackModels,
    buildGeminiCliOptions,
    canFallbackFromCliToApi,
    DEFAULT_GEMINI_REST_FALLBACK_MODELS,
} from '@/lib/llm';
import { buildGeminiContents } from '@/lib/llm/providers/gemini-rest';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '@/lib/llm';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { loadSkills, findSkill, invalidateSkillsCache } from '@/lib/skills';
import { calculateGeminiCost, type GeminiUsageMetadata } from '@/lib/geminiCostCalculator';
import { formatMemoryForPrompt } from '@/lib/userMemory';
import { verifyEditWithAi, shouldVerifyEdit } from '@/lib/editVerifier';
import {
    createLoopDetectionState,
    detectLoopBeforeExecution,
    recordToolCallResults,
    checkNoProgressWarning,
} from '@/lib/loopDetection';
import type { MemoryEntry } from '@/lib/userMemory';
import {
    buildLongFormToolContext,
    buildPlanningPrompt,
    buildSectionPrompt,
    buildMainEditorPrompt,
    clampPageCount,
    selectPromptVariant,
} from '@/lib/prompts';
import {
    normalizeDecimalCommaSpacing as normalizeSharedDecimalCommaSpacing,
    normalizeAllSpacing as normalizeSharedAllSpacing,
    normalizeSpacing as normalizeSharedSpacing,
    buildDecimalCommaFlexibleRegex,
} from '@/lib/normalizeSpacing';
import type { EditScope, SectionInfo, AgentRole } from '@/lib/prompts';
import {
    createThinkingChain,
    addStep,
    finalizeStep,
    buildTaskPlanPayload,
} from '@/lib/thinkingChain';
import type { ThinkingChain, ReasoningStep } from '@/lib/thinkingChain';
import {
    classifyTaskType,
    classifyTaskComplexity,
    buildVisibleTaskSteps,
    getSkillComplexity,
} from '@/lib/taskClassifier';
import type { TaskType } from '@/lib/taskClassifier';

export { buildSearchQueries, performWebSearch };

// ── Utilidades ────────────────────────────────────────────────────────────────

// stripCodeFences, extractJsonObject, rescueTruncatedJson, sanitizeJsonControlChars
// importados desde @/lib/jsonUtils

function sse(data: object): string {
    return `data: ${JSON.stringify(data)}\n\n`;
}

function buildCommentResolutionContext(
    solving: { id: string; text: string; blockIndices: number[]; selection: string } | undefined,
    related: { id: string; text: string; blockIndices: number[] }[]
): string {
    if (!solving) return '';
    const lines: string[] = [
        '\n\nCONTEXTO DE RESOLUCIÓN DE COMENTARIOS:',
        `Comentario principal (id: "${solving.id}"): "${solving.text}"`,
        `Fragmento: "${String(solving.selection).slice(0, 200)}"`,
    ];
    if (related?.length > 0) {
        lines.push('\nComentarios relacionados pendientes (evalúa si tu cambio los resuelve también):');
        for (const c of related.slice(0, 5)) {
            lines.push(`  - id:"${c.id}" | "${c.text}" | bloques:[${c.blockIndices.join(',')}]`);
        }
    }
    lines.push('\nSi resuelves algún comentario relacionado, incluye sus IDs en resolved_comment_ids del JSON.');
    return lines.join('\n');
}

function classifyError(err: any): 'rate_limit' | 'auth' | 'auth_permanent' | 'billing' | 'context_overflow' | 'timeout' | 'unknown' {
    const msg = String(err?.message ?? '').toLowerCase();
    const status = err?.status ?? 0;
    const name = String(err?.name ?? '').toLowerCase();
    const code = Number(err?.code ?? 0);
    if (status === 429 || msg.includes('429') || ['quota', 'rate limit', 'resource_exhausted'].some(k => msg.includes(k))) return 'rate_limit';
    if (status === 402 || ['billing', 'payment required', 'insufficient quota'].some(k => msg.includes(k))) return 'billing';
    if ((status === 403 && ['api_key_invalid', 'permission_denied', 'invalid api key'].some(k => msg.includes(k.toLowerCase()))) ||
        msg.includes('api_key_invalid')) return 'auth_permanent';
    if (status === 401 || status === 403 || ['invalid api key', 'permission'].some(k => msg.includes(k))) return 'auth';
    if (['context length', 'token limit', 'too many tokens', 'context window', 'maximum context'].some(k => msg.includes(k))) return 'context_overflow';
    if (
        status === 408
        || code === 23
        || name.includes('timeouterror')
        || name === 'aborterror'
        || ['timeout', 'timed out', 'aborted'].some(k => msg.includes(k))
    ) return 'timeout';
    return 'unknown';
}


// ── Reparador de JSON malformado ──────────────────────────────────────────────
// stripCodeFences, extractJsonObject, rescueTruncatedJson, sanitizeJsonControlChars
// importados desde @/lib/jsonUtils


/** Extrae todas las URLs http(s) de un array de bloques Reference */
function extractRefUrls(blocks: any[]): string[] {
    if (!Array.isArray(blocks)) return [];
    const urls = new Set<string>();

    const extractUrlsFromText = (text: string): string[] => {
        // Match http/https URLs. Stops at whitespace and common delimiters.
        // Parentheses are allowed since valid URLs can contain them.
        const urlRegex = /https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi;
        const found: string[] = [];
        let match;
        while ((match = urlRegex.exec(text)) !== null) {
            let candidate = match[0];
            // Strip leading paren if the URL was wrapped like (https://...)
            if (candidate.startsWith('(') && candidate.endsWith(')')) {
                candidate = candidate.slice(1, -1);
            }
            // Strip trailing punctuation that belongs to surrounding text.
            // Don't strip ) if the URL contains a ( — it's likely part of the URL.
            if (candidate.includes('(')) {
                candidate = candidate.replace(/[.,;:!?]+$/, '');
            } else {
                candidate = candidate.replace(/[.,;:!?)]+$/, '');
            }
            // Validate structurally
            try { new URL(candidate); } catch { continue; }
            found.push(candidate);
        }
        return found;
    };

    for (const b of blocks) {
        if (b.type === 'Reference' && b.text) {
            const text = String(b.text);
            for (const url of extractUrlsFromText(text)) {
                urls.add(url);
            }
            const doiRegex = /\b10\.\d{4,9}\/[^\s<>"{}|\\^`\[\]]+/gi;
            let doiMatch;
            while ((doiMatch = doiRegex.exec(text)) !== null) {
                const doi = doiMatch[0].replace(/[.,;:!?)]+$/, '');
                urls.add(`https://doi.org/${doi}`);
            }
        }
    }
    return [...urls];
}

/**
 * Compara el titulo/siteName/dominio de la pagina descargada contra el texto
 * del bloque de referencia. Si ninguna palabra significativa de la pagina
 * aparece en la referencia, emite una advertencia de posible error de URL.
 */
function detectClaimMismatch(referenceText: string, pageTitle: string, pageSiteName?: string, resolvedDomain?: string): string {
    if (!pageTitle && !pageSiteName) return '';

    // Strip URLs from reference text so domain words in the URL don't
    // mask a genuine content mismatch
    const refWithoutUrls = referenceText.replace(/https?:\/\/[^\s]+/gi, '');
    const refLower = refWithoutUrls.toLowerCase();

    let domainName = '';
    if (resolvedDomain) {
        domainName = resolvedDomain.replace(/^www\./, '').replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
    }

    const pageTokens = new Set(
        [pageTitle, pageSiteName, domainName]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .split(/[\s\-_.]+/)
            .filter(w => w.length > 3)
    );

    const matches = [...pageTokens].filter(token => refLower.includes(token));

    if (matches.length === 0 && pageTokens.size >= 2) {
        const pageLabel = pageSiteName || domainName || pageTitle.slice(0, 60);
        return `REFERENCE-CONTENT MISMATCH: La pagina web parece ser de "${pageLabel}" pero la referencia podria estar describiendo una fuente distinta. Verifica que la URL corresponda realmente a la fuente citada.`;
    }

    return '';
}

function getFetchBatchEndIndex(call: ToolCall, totalReferences: number): number | null {
    if (call.name !== 'fetch_batch_references') return null;
    const startRaw = Number(call.args?.startIndex ?? call.args?.start ?? 0);
    const limitRaw = Number(call.args?.limit ?? 10);
    const startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    return Math.min(totalReferences, startIndex + limit);
}

function getReferenceRange(call: ToolCall, totalReferences: number): { startIndex: number; limit: number; endIndex: number } | null {
    if (call.name !== 'fetch_batch_references' && call.name !== 'verify_reference_content_APA7') return null;
    const startRaw = Number(call.args?.startIndex ?? call.args?.start ?? 0);
    const limitRaw = Number(call.args?.limit ?? 10);
    const startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    return {
        startIndex,
        limit,
        endIndex: Math.min(totalReferences, startIndex + limit),
    };
}

export function trimCoveredReferenceRangeCallsForTest(
    calls: ToolCall[],
    referenceCount: number,
    fetchedReferenceEndIndex: number,
): ToolCall[] {
    if (referenceCount <= 0 || fetchedReferenceEndIndex <= 0) return calls;
    return calls.flatMap(call => {
        // verify_reference_content_APA7 es validación semántica dirigida, no lectura masiva.
        // No descartarla aunque su rango se solape con fetch_batch_references ya ejecutado.
        if (call.name === 'verify_reference_content_APA7') return [call];
        if (call.name !== 'fetch_batch_references') return [call];
        const range = getReferenceRange(call, referenceCount);
        if (!range) return [call];
        if (range.endIndex <= fetchedReferenceEndIndex) {
            info(`[loop] Descartando ${call.name}(${range.startIndex}-${range.endIndex - 1}) - rango de referencias ya leido`);
            return [];
        }
        if (range.startIndex < fetchedReferenceEndIndex) {
            const trimmedLimit = Math.max(1, range.endIndex - fetchedReferenceEndIndex);
            info(`[loop] Recortando ${call.name}(${range.startIndex}-${range.endIndex - 1}) a ${fetchedReferenceEndIndex}-${range.endIndex - 1}`);
            return [{
                ...call,
                args: {
                    ...call.args,
                    startIndex: fetchedReferenceEndIndex,
                    start: undefined,
                    limit: trimmedLimit,
                },
            }];
        }
        return [call];
    });
}

function normalizeReferenceToolArgsForKey(call: ToolCall): Record<string, unknown> {
    const args = call.args && typeof call.args === 'object' ? call.args : {};
    if (call.name !== 'verify_reference_content_APA7' && call.name !== 'fetch_batch_references') return args;

    const normalized: Record<string, unknown> = { ...args };
    const startRaw = Number(args.startIndex ?? args.start ?? 0);
    const limitRaw = Number(args.limit ?? 10);
    normalized.startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    normalized.limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    delete normalized.start;
    return normalized;
}

function stableStringifyForToolKey(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableStringifyForToolKey).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, nested]) => `${JSON.stringify(key)}:${stableStringifyForToolKey(nested)}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

export function dedupeSameRoundToolCallsForTest(calls: ToolCall[]): ToolCall[] {
    const seen = new Set<string>();
    return calls.filter(call => {
        const key = `${call.name}:${stableStringifyForToolKey(normalizeReferenceToolArgsForKey(call))}`;
        if (seen.has(key)) {
            info(`[loop] Descartando llamada duplicada ${call.name}`);
            return false;
        }
        seen.add(key);
        return true;
    });
}

function buildVerificationPendingItems(params: {
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    referenceCorrectionRequested: boolean;
    referenceCorrectionDone: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionDone: boolean;
    auditInTextCitationRequested: boolean;
    citationAuditDone: boolean;
}): string[] {
    const pending: string[] = [];
    if (
        params.referenceCount > 0
        && params.fetchedReferenceEndIndex > 0
        && params.fetchedReferenceEndIndex < params.referenceCount
    ) {
        pending.push(`Solo se leyeron ${params.fetchedReferenceEndIndex}/${params.referenceCount} referencias; no afirmes auditoria completa de fuentes.`);
    }
    if (params.referenceCorrectionRequested && !params.referenceCorrectionDone) {
        pending.push('La correccion final de referencias APA 7 quedo pendiente.');
    }
    if (params.correctInTextCitationRequested && !params.citationCorrectionDone) {
        pending.push('La correccion de citas intratextuales quedo pendiente.');
    }
    if (params.auditInTextCitationRequested && !params.citationAuditDone) {
        pending.push('La auditoria de correspondencia entre citas intratextuales y referencias quedo pendiente.');
    }
    return pending;
}

function appendVerificationLimitations(explanation: string, pendingItems: string[]): string {
    const result = pendingItems.length === 0
        ? explanation
        : [
            explanation,
            '',
            'Limitaciones de la verificacion:',
            ...pendingItems.map(item => `- ${item}`),
        ].join('\n');
    // Corregir espaciado del LLM (comas pegadas a números, letras+dígitos sin espacio, etc.)
    return normalizeSpacing(result);
}

type ReviewChangeSummary = {
    explanation?: string;
    modifiedBlocks?: number;
    updates?: unknown[];
};

type CitationAuditSummary = {
    explanation?: string;
    totalCitationsReviewed?: number;
    unmatchedCitations?: number;
    issues?: unknown[];
};

function countStructuredReviewChanges(review: ReviewChangeSummary | null | undefined): number {
    if (!review) return 0;
    if (Number.isFinite(review.modifiedBlocks)) return Math.max(0, Number(review.modifiedBlocks));
    return Array.isArray(review.updates) ? review.updates.length : 0;
}

function pluralizeEs(count: number, singular: string, plural: string = `${singular}s`): string {
    return count === 1 ? singular : plural;
}

function getCitationAuditCounts(audit: CitationAuditSummary | null | undefined): { total: number; unmatched: number; issues: number } {
    if (!audit) return { total: 0, unmatched: 0, issues: 0 };
    const totalRaw = Number(audit.totalCitationsReviewed ?? 0);
    const unmatchedRaw = Number(audit.unmatchedCitations ?? 0);
    return {
        total: Number.isFinite(totalRaw) ? Math.max(0, totalRaw) : 0,
        unmatched: Number.isFinite(unmatchedRaw) ? Math.max(0, unmatchedRaw) : 0,
        issues: Array.isArray(audit.issues) ? audit.issues.length : 0,
    };
}

function normalizeDisplayText(text: string): string {
    return text
        .replace(/,(\S)/g, ', $1')
        .replace(/;(\S)/g, '; $1')
        .replace(/\.(\S)/g, '. $1')
        .replace(/\)(\S)/g, ') $1')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildCitationAuditIssuePreview(audit: CitationAuditSummary | null | undefined): string[] {
    if (!audit || !Array.isArray(audit.issues)) return [];
    return audit.issues.slice(0, 20).map((issue, index) => {
        const item = issue && typeof issue === 'object' ? issue as Record<string, unknown> : {};
        const rawCitationText = typeof item.citationText === 'string' ? item.citationText : `cita ${index + 1}`;
        const citationText = normalizeDisplayText(rawCitationText);
        const blockIndex = typeof item.blockIndex === 'number' ? `bloque ${item.blockIndex}` : 'bloque sin indice';
        const reason = typeof item.reason === 'string' ? item.reason : 'sin detalle adicional';
        return `- ${blockIndex}: ${citationText} (${reason})`;
    });
}

function buildCitationAuditEditorContext(audit: CitationAuditSummary): string {
    const { total, unmatched, issues } = getCitationAuditCounts(audit);
    const issueLines = buildCitationAuditIssuePreview(audit);
    return [
        '',
        'PENDIENTES DE AUDITORIA DE CITAS PARA EL EDITOR PRINCIPAL:',
        `Se revisaron ${total} citas. Quedan ${unmatched} citas sin correspondencia exacta y ${issues} problemas por resolver.`,
        'Instrucciones:',
        '- Corrige el texto, la cita intratextual o la referencia afectada cuando la evidencia permita resolverlo.',
        '- Si una afirmacion esta sobreatribuida, elimina o matiza la afirmacion; no inventes respaldo.',
        '- Si falta metadato bibliografico verificable, ajusta la referencia y la cita para que coincidan.',
        '- Si no hay evidencia suficiente para corregir, deja el pendiente visible en la explicacion final.',
        issueLines.length > 0 ? 'Primeros pendientes:' : '',
        ...issueLines,
    ].filter(Boolean).join('\n');
}

function extractChangeDetails(updates: unknown[], maxItems: number): string[] {
    if (!Array.isArray(updates) || updates.length === 0) return [];
    return updates.slice(0, maxItems).map((u: any, i: number) => {
        const idx = typeof u.blockIndex === 'number' ? u.blockIndex : i;
        const reason = typeof u.reason === 'string' && u.reason.trim() ? u.reason.trim() : '';
        const rawPreview = typeof u.newText === 'string'
            ? u.newText.slice(0, 80).replace(/\n/g, ' ')
            : 'texto ajustado';
        const preview = normalizeDisplayText(rawPreview);
        return reason
            ? `  Bloque ${idx}: ${reason} → "${preview}${u.newText?.length > 80 ? '…' : ''}"`
            : `  Bloque ${idx}: → "${preview}${u.newText?.length > 80 ? '…' : ''}"`;
    });
}

function buildCombinedReviewExplanation(params: {
    referenceCorrection?: ReviewChangeSummary | null;
    citationCorrection?: ReviewChangeSummary | null;
    citationAudit?: CitationAuditSummary | null;
    unusedReferences?: { deletedCount: number; total: number; details: string[] } | null;
}): string {
    const sections: string[] = [];

    if (params.unusedReferences && params.unusedReferences.details.length > 0) {
        const { deletedCount, total, details } = params.unusedReferences;
        const preview = details.slice(0, 10).map(d => `  - ${d}`).join('\n');
        const remaining = details.length > 10 ? `\n  ...y ${details.length - 10} mas` : '';
        sections.push([
            deletedCount > 0
                ? `Referencias no citadas: se eliminaron ${deletedCount} de ${total} referencia${deletedCount !== 1 ? 's' : ''} que no aparecian citadas en el texto.`
                : `Referencias no citadas: se detectaron ${details.length} de ${total} referencia${details.length !== 1 ? 's' : ''} sin cita en el texto. No se elimino ninguna.`,
            preview,
            remaining,
        ].filter(Boolean).join('\n'));
    }

    if (params.referenceCorrection) {
        const changed = countStructuredReviewChanges(params.referenceCorrection);
        if (changed > 0) {
            const details = extractChangeDetails(params.referenceCorrection.updates ?? [], 10);
            sections.push([
                `Referencias: se aplicaron ajustes APA 7 en ${changed} ${pluralizeEs(changed, 'bloque')}.`,
                ...details,
                changed > 10 ? `  ...y ${changed - 10} ${pluralizeEs(changed - 10, 'bloque')} mas.` : '',
            ].filter(Boolean).join('\n'));
        } else {
            sections.push('Referencias: se reviso la bibliografia con la evidencia recuperada y no se detectaron cambios formales pendientes.');
        }
    }

    if (params.citationCorrection) {
        const changed = countStructuredReviewChanges(params.citationCorrection);
        if (changed > 0) {
            const details = extractChangeDetails(params.citationCorrection.updates ?? [], 10);
            const aiUpdateCount = Array.isArray(params.citationCorrection.updates) ? params.citationCorrection.updates.length : 0;
            const autoCount = changed - aiUpdateCount;
            const note = details.length === 0
                ? '  (Cambios automaticos: normalizacion de puntuacion, espacios y formato APA basico)'
                : autoCount > 0
                    ? `  (+ ${autoCount} ${pluralizeEs(autoCount, 'bloque')} con ajustes automaticos de formato)`
                    : '';
            sections.push([
                `Citas intratextuales: se normalizo el formato APA 7 en ${changed} ${pluralizeEs(changed, 'bloque')}.`,
                ...details,
                note,
                changed > 10 && details.length > 0 ? `  ...y ${changed - 10} ${pluralizeEs(changed - 10, 'bloque')} mas en total.` : '',
            ].filter(Boolean).join('\n'));
        } else {
            sections.push('Citas intratextuales: se reviso el formato APA 7 y no se requirieron cambios de texto.');
        }
    }

    if (params.citationAudit) {
        const { total, unmatched, issues } = getCitationAuditCounts(params.citationAudit);
        const totalPrefix = total > 0 ? `se revisaron ${total} ${pluralizeEs(total, 'cita')} y ` : '';
        if (unmatched > 0 || issues > 0) {
            sections.push(`Auditoria final de citas: ${totalPrefix}quedan ${unmatched} ${pluralizeEs(unmatched, 'cita')} sin correspondencia exacta y ${issues} ${pluralizeEs(issues, 'problema')} por revisar. No se debe presentar esta tarea como validacion completa hasta resolver esos pendientes.`);
            const preview = buildCitationAuditIssuePreview(params.citationAudit);
            if (preview.length > 0) {
                sections.push([
                    'Primeros pendientes detectados:',
                    ...preview,
                ].join('\n'));
            }
        } else {
            sections.push(`Auditoria final de citas: ${totalPrefix}no quedaron citas huerfanas ni problemas de correspondencia pendientes.`);
        }
    }

    if (sections.length > 0) {
        sections.push('Estado final: la auditoria mas reciente es la fuente de verdad para decidir si la verificacion quedo completa o parcial.');
        return sections.join('\n\n');
    }

    return [
        params.referenceCorrection?.explanation,
        params.citationCorrection?.explanation,
        params.citationAudit?.explanation,
    ].filter(Boolean).join('\n\n');
}

function appendUnusedReferencesDetails(explanation: string, unusedReferences?: { deletedCount: number; total: number; details: string[] } | null): string {
    if (!unusedReferences || unusedReferences.details.length === 0) return explanation;
    const alreadyDetailed = unusedReferences.details.some(detail => {
        const author = detail.match(/: ([^(]+)\s+\(/)?.[1]?.trim();
        return author ? explanation.includes(author) : explanation.includes(detail.slice(0, 40));
    });
    if (alreadyDetailed) return explanation;

    const header = unusedReferences.deletedCount > 0
        ? `Referencias huerfanas eliminadas (${unusedReferences.deletedCount}/${unusedReferences.total}):`
        : `Referencias huerfanas detectadas (${unusedReferences.details.length}/${unusedReferences.total}); no se elimino ninguna:`;
    const list = unusedReferences.details.map(detail => `- ${detail}`).join('\n');
    return [explanation.trim(), '', header, list].filter(Boolean).join('\n');
}

function normalizeTextForMatching(value: string): string {
    const normalized = value.normalize('NFD').toLowerCase();
    let interim = '';

    for (const char of normalized) {
        const code = char.charCodeAt(0);
        if (code >= 0x0300 && code <= 0x036f) continue;

        const isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
        const isWhitespace = char === ' ' || char === '\n' || char === '\t' || char === '\r';
        interim += isAlphaNum || isWhitespace ? char : ' ';
    }

    const compact: string[] = [];
    let previousWasSpace = true;
    for (const char of interim) {
        if (char === ' ') {
            if (!previousWasSpace) compact.push(' ');
            previousWasSpace = true;
        } else {
            compact.push(char);
            previousWasSpace = false;
        }
    }

    return compact.join('').trim();
}

/**
 * Reemplaza srcs base64 de Figure/HeaderImage con tokens __EXISTING_IMG_N__ para reducir tamaño.
 * Usado en resultados de herramientas (search_document, read_blocks) antes de enviarse al AI.
 */
function sanitizeBlockSrcsForAI(blocks: any[]): any[] {
    let count = 0;
    return blocks.map(b => {
        if ((b?.type === 'Figure' || b?.type === 'HeaderImage') &&
            typeof b.metadata?.src === 'string' && b.metadata.src.startsWith('data:')) {
            // Usar el índice global del documento (_index) como token para que
            // resolveImageTokens pueda resolver por posición exacta en originalBlocks.
            // Si no hay _index (ej: búsqueda puntual), caer al contador local.
            const tokenIdx = b._index ?? count++;
            return { ...b, metadata: { ...b.metadata, src: `__EXISTING_IMG_${tokenIdx}__` } };
        }
        return b;
    });
}

function resolveImageTokens(blocks: any[], chatImages: any[], originalBlocks?: any[]): any[] {
    // First pass: resolve __ATTACHED_IMAGE_N__ tokens using chatImages from current request
    const afterFirst = (!Array.isArray(chatImages) || !chatImages.length) ? blocks : blocks.map((block: any) => {
        if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
            const match = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
            if (match) {
                const img = chatImages[parseInt(match[1], 10)];
                if (img) return { ...block, metadata: { ...block.metadata, src: `data:${img.mimeType};base64,${img.data}` } };
            }
        }
        return block;
    });

    // Collect resolved srcs (data: URLs) from processed blocks
    const collectDataSrcs = (arr: any[]) => arr
        .filter((b: any) => (b.type === 'Figure' || b.type === 'HeaderImage') &&
            typeof b.metadata?.src === 'string' && b.metadata.src.startsWith('data:'))
        .map((b: any) => b.metadata.src as string);

    // Second pass: resolve remaining tokens using data: srcs found in processed blocks
    // or in originalBlocks (pre-op document state, preserves srcs that AI replaced with tokens)
    const resolvedSrcs = collectDataSrcs(afterFirst);
    const originalSrcs = originalBlocks ? collectDataSrcs(originalBlocks) : [];

    if (!resolvedSrcs.length && !originalSrcs.length) return afterFirst;

    return afterFirst.map((block: any) => {
        if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
            // Resolve __ATTACHED_IMAGE_N__ (new image attached in chat, cross-ref fallback)
            const attachedMatch = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
            if (attachedMatch) {
                const idx = parseInt(attachedMatch[1], 10);
                const src = resolvedSrcs[idx] ?? resolvedSrcs[0] ?? originalSrcs[idx] ?? originalSrcs[0];
                if (src) return { ...block, metadata: { ...block.metadata, src } };
            }
            // Resolve __EXISTING_IMG_N__ (base64 stripped from prompt context, restored from original blocks)
            // N es el índice global del bloque en el documento (b._index), NO un índice secuencial.
            const existingMatch = block.metadata.src.match(/^__EXISTING_IMG_(\d+)__$/);
            if (existingMatch) {
                const idx = parseInt(existingMatch[1], 10);
                // Intento 1: resolver por posición exacta en el documento original (índice global)
                const byDocIdx = originalBlocks && originalBlocks[idx];
                if (byDocIdx &&
                    (byDocIdx.type === 'Figure' || byDocIdx.type === 'HeaderImage') &&
                    typeof byDocIdx.metadata?.src === 'string' &&
                    byDocIdx.metadata.src.startsWith('data:')) {
                    return { ...block, metadata: { ...block.metadata, src: byDocIdx.metadata.src } };
                }
                // Fallback: resolución secuencial legacy (para tokens sin _index)
                const src = originalSrcs[idx] ?? originalSrcs[0] ?? resolvedSrcs[idx] ?? resolvedSrcs[0];
                if (src) return { ...block, metadata: { ...block.metadata, src } };
            }
        }
        return block;
    });
}

function countWords(text: string): number {
    const trimmed = normalizeTextForMatching(text);
    if (!trimmed) return 0;
    return trimmed.split(' ').filter(Boolean).length;
}

function countWordsInBlocks(blocks: any[] | null | undefined): number {
    if (!Array.isArray(blocks) || blocks.length === 0) return 0;
    return blocks.reduce((sum, block) => {
        const text = typeof block?.text === 'string' ? block.text : '';
        return sum + countWords(text);
    }, 0);
}

export function formatReadBlocksRange(args?: Record<string, unknown>): string {
    const arg = args ?? {};
    const fromRaw = arg.from ?? arg.start; const from = typeof fromRaw === 'number' ? fromRaw : Number(fromRaw);
    const toRawArg = arg.to ?? arg.end; const toRaw = typeof toRawArg === 'number' ? toRawArg : Number(toRawArg);
    const hasFrom = Number.isFinite(from);
    const hasTo = Number.isFinite(toRaw);
    if (hasFrom) {
        const to = hasTo ? toRaw : from;
        return `[${from}–${to}]`;
    }
    if (Array.isArray(arg.block_indices) && arg.block_indices.length > 0) {
        const values = (arg.block_indices as number[]).slice(0, 4).join(', ');
        return `[${values}${(arg.block_indices as number[]).length > 4 ? '...' : ''}]`;
    }
    return '';
}

export function formatEditDocumentDetail(args?: Record<string, unknown>): string {
    const ops: any[] = Array.isArray(args?.ops) ? args.ops : [];
    if (ops.length === 0) return 'sin operaciones';
    const typeCount: Record<string, number> = {};
    for (const op of ops) {
        const t = typeof op?.op === 'string' ? op.op : 'modify';
        typeCount[t] = (typeCount[t] ?? 0) + 1;
    }
    const types = Object.keys(typeCount).slice(0, 2);
    return `${ops.length} op${ops.length > 1 ? 's' : ''} · ${types.join(', ')}${Object.keys(typeCount).length > 2 ? '...' : ''}`;
}

export function detectRiskyDeleteInsertRewrite(ops: any[]): string | null {
    if (!Array.isArray(ops) || ops.length < 10) return null;
    const deletes = ops.filter(op => op?.op === 'delete');
    const inserts = ops.filter(op => op?.op === 'insert');
    if (deletes.length < 5 || inserts.length < 5) return null;

    const deleteIndexes = deletes
        .map(op => Number(op?.index))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
    const contiguous =
        deleteIndexes.length > 0 &&
        deleteIndexes.every((value, idx) => idx === 0 || value === deleteIndexes[idx - 1] + 1);
    const insertedTypes = new Set(inserts.map(op => op?.block?.type).filter(Boolean));
    const mostlyReferences = insertedTypes.size === 1 && insertedTypes.has('Reference');

    if (contiguous || mostlyReferences || deletes.length + inserts.length >= Math.max(10, ops.length * 0.8)) {
        return `Edicion masiva riesgosa detectada: ${deletes.length} delete + ${inserts.length} insert. Para ordenar referencias usa sort_references; para reordenar o corregir otras secciones existentes usa move/modify/patch_text y conserva los bloques originales; no borres y reconstruyas un rango completo.`;
    }
    return null;
}

export function resultLooksLikeToolError(result: string): boolean {
    return /^\s*(error|error de seguridad)\b/i.test(result);
}

export function toolStepInfo(name: string, args?: Record<string, unknown>): { label: string; detail: string } {
    const arg = args ?? {};
    if (name === 'web_search') {
        const q = typeof arg.query === 'string' ? `"${arg.query.slice(0, 60)}"` : '';
        return { label: 'Búsqueda web', detail: q };
    }
    if (name === 'check_link_connectivity') return { label: 'Verificar enlaces', detail: '' };
    if (name === 'audit_all_links') return { label: 'Auditar enlaces', detail: 'Todas las referencias' };
    if (name === 'verify_reference_content_APA7' || name === 'fetch_batch_references') {
        const start = Number(arg.startIndex ?? 0);
        const limit = Number(arg.limit ?? 5);
        return { label: 'Leer referencias', detail: `índices [${start} a ${start + limit - 1}]` };
    }
    if (name === 'resolve_doi') {
        const d = typeof arg.doi === 'string' ? arg.doi.slice(0, 40) : '';
        return { label: 'Resolver DOI', detail: d };
    }
    if (name === 'correct_in_text_citations') return { label: 'Corregir citas en el texto', detail: 'Aplicando formato APA 7' };
    if (name === 'enforce_parenthetical_citations') return { label: 'Ajustar citas parentéticas', detail: 'Convirtiendo al formato (Autor, Año)' };
    if (name === 'audit_in_text_citations') return { label: 'Revisar citas en el texto', detail: 'Detectando citas huérfanas o inconsistentes' };
    if (name === 'find_unused_references') return { label: 'Buscar referencias no citadas', detail: 'Detectando referencias sin uso en el texto' };
    if (name === 'correct_references') return { label: 'Corregir referencias', detail: 'Ajustando la bibliografía a APA 7' };
    if (name === 'plan_long_form_writing') return { label: 'Planificar escritura', detail: 'estructura por secciones' };
    if (name === 'list_document_versions') return { label: 'Consultar historial', detail: 'Versiones recientes' };
    if (name === 'read_version_blocks') return { label: 'Leer historial', detail: 'Contenido anterior del documento' };
    if (name === 'search_document' || name === 'grep_search') {
        const q = typeof arg.query === 'string' ? `"${arg.query.slice(0, 50)}"` : '';
        return { label: 'Buscar en documento', detail: q };
    }
    if (name === 'read_blocks') {
        const range = formatReadBlocksRange(arg);
        return { label: 'Leer bloques', detail: range };
    }
    if (name === 'edit_document') {
        return { label: 'Editar documento', detail: formatEditDocumentDetail(arg) };
    }
    if (name === 'get_document_stats') return { label: 'Estadísticas del doc', detail: '' };
    if (name === 'add_comments') return { label: 'Agregar comentarios', detail: '' };
    if (name === 'edit_comments') return { label: 'Editar comentarios', detail: '' };
    if (name === 'ask_clarification') return { label: 'Pedir aclaración', detail: '' };
    if (name === 'edit_chart') return { label: 'Editar gráfica', detail: '' };
    if (name.startsWith('skill_')) {
        const skillName = name.replace('skill_', '').replace(/_/g, ' ');
        return { label: 'Activar habilidad', detail: skillName };
    }
    return { label: name.replace(/_/g, ' '), detail: '' };
}

function buildToolExecutionKey(call: ToolCall): string {
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? call.args as Record<string, unknown>
        : {};

    if (call.name === 'web_search' || call.name === 'search_document') {
        const query = normalizePlannerTextArg(args.query);
        const type = normalizePlannerTextArg(args.type);
        return `${call.name}:${query ?? ''}:${type ?? ''}`;
    }

    if (call.name === 'grep_search') {
        const regex = normalizePlannerTextArg(args.regex);
        const type = normalizePlannerTextArg(args.type);
        return `${call.name}:${regex ?? ''}:${type ?? ''}:${args.case_insensitive === false ? 'case' : 'nocase'}`;
    }

    if (call.name === 'read_blocks') {
        const fromRaw = args.from ?? args.start ?? 0;
        const toRaw = args.to ?? args.end ?? fromRaw;
        const from = Number(fromRaw);
        const to = Number(toRaw);
        return `${call.name}:${from}-${to}`;
    }

    if (call.name === 'check_link_connectivity') {
        const query = normalizePlannerTextArg(args.query);
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
                .sort()
            : [];
        return `${call.name}:${query ?? ''}:${urls.join('|')}`;
    }

    if (call.name === 'verify_reference_content_APA7') {
        const startIndex = Number(args.startIndex ?? args.start ?? 0);
        const limit = Number(args.limit ?? 10);
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
                .sort()
            : [];
        const blockIndices = Array.isArray(args.blockIndices)
            ? (args.blockIndices as unknown[]).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
            : [];
        // NORMALIZACIÓN CRÍTICA: Ignoramos el query para evitar que cambios sutiles de texto
        // permitan a la IA repetir el mismo rango en la misma sesión.
        return `${call.name}:${startIndex}:${limit}:${blockIndices.join(',')}:${urls.join('|')}`;
    }

    if (call.name === 'fetch_batch_references') {
        const startIndex = Number(args.startIndex ?? args.start ?? 0);
        const limit = Number(args.limit ?? 10);
        return `${call.name}:${startIndex}:${limit}`;
    }

    if (call.name === 'read_version_blocks') {
        return `${call.name}:${normalizePlannerTextArg(args.versionId) ?? 'latest'}:${normalizePlannerTextArg(args.type) ?? ''}:${normalizePlannerTextArg(args.query) ?? ''}`;
    }

    return `${call.name}:${JSON.stringify(args)}`;
}

function hasNonEmptyStringArrayArg(call: ToolCall, key: string): boolean {
    const value = call.args?.[key];
    return Array.isArray(value) && value.some(item => typeof item === 'string' && item.trim().length > 0);
}

function hasRunnableEditOps(call: ToolCall): boolean {
    return call.name !== 'edit_document' || (Array.isArray(call.args?.ops) && call.args.ops.length > 0);
}

export function buildLocalReferenceTextPatchPlanForTest(patch: {
    search?: unknown;
    replace?: unknown;
    blockType?: unknown;
}): ToolCall[] | null {
    const search = typeof patch.search === 'string' ? patch.search : '';
    const replace = typeof patch.replace === 'string' ? patch.replace : '';
    const blockType = typeof patch.blockType === 'string' ? patch.blockType : 'Reference';
    if (!search) return null;
    return [{
        name: 'edit_document',
        args: {
            ops: [{
                op: 'patch_text_all',
                search,
                replace,
                type: blockType,
            }],
        },
    }];
}

export function buildCodexFunctionCallItemIdForTest(callId: string): string {
    const normalized = callId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    return normalized.startsWith('fc_') ? normalized : `fc_${normalized}`;
}

type ToolExecutionStatus = 'planned' | 'running' | 'succeeded' | 'failed' | 'skipped';

type ToolExecutionRecord = {
    key: string;
    name: string;
    loop: number;
    status: ToolExecutionStatus;
    argsPreview: string;
    startedAt?: number;
    durationMs?: number;
    resultLength?: number;
    error?: string;
};

function previewToolArgs(args: Record<string, unknown> | undefined): string {
    if (!args || Object.keys(args).length === 0) return '{}';
    const raw = JSON.stringify(args);
    return raw.length > 180 ? `${raw.slice(0, 180)}...` : raw;
}

function recordToolExecution(
    records: ToolExecutionRecord[],
    byKey: Map<string, ToolExecutionRecord>,
    call: ToolCall,
    status: ToolExecutionStatus,
    loop: number,
    detail: { resultLength?: number; error?: string } = {},
): ToolExecutionRecord {
    const key = buildToolExecutionKey(call);
    let record = byKey.get(key);
    if (!record) {
        record = {
            key,
            name: call.name,
            loop,
            status: 'planned',
            argsPreview: previewToolArgs(call.args),
        };
        records.push(record);
        byKey.set(key, record);
    }

    if (status === 'running' && !record.startedAt) {
        record.startedAt = Date.now();
    }
    if (status === 'succeeded' || status === 'failed' || status === 'skipped') {
        record.durationMs = record.startedAt ? Date.now() - record.startedAt : record.durationMs;
    }
    record.status = status;
    if (typeof detail.resultLength === 'number') record.resultLength = detail.resultLength;
    if (detail.error) record.error = detail.error;
    return record;
}

function buildToolExecutionEvidence(records: ToolExecutionRecord[]): string[] {
    if (records.length === 0) return ['- Herramientas planeadas: ninguna.'];

    const counts = records.reduce((acc, record) => {
        acc[record.status] = (acc[record.status] ?? 0) + 1;
        return acc;
    }, {} as Record<ToolExecutionStatus, number>);
    const succeededNames = records
        .filter(record => record.status === 'succeeded')
        .map(record => record.name);
    const incomplete = records.filter(record => record.status !== 'succeeded');

    return [
        `- Herramientas planeadas: ${records.length}.`,
        `- Herramientas con resultado real: ${counts.succeeded ?? 0}${succeededNames.length > 0 ? ` (${Array.from(new Set(succeededNames)).join(', ')})` : ''}.`,
        `- Herramientas sin resultado exitoso: ${incomplete.length > 0 ? incomplete.map(record => `${record.name}:${record.status}${record.error ? ` (${record.error.slice(0, 80)})` : ''}`).join(' | ') : 'ninguna'}.`,
    ];
}

function buildToolExecutionPendingItems(records: ToolExecutionRecord[]): string[] {
    return records
        .filter(record => record.status !== 'succeeded')
        .map(record => {
            if (record.status === 'failed') return `La herramienta ${record.name} fallo; no afirmes que esa parte quedo completada.`;
            if (record.status === 'skipped') return `La herramienta ${record.name} no produjo resultado util; no uses esa parte como evidencia.`;
            return `La herramienta ${record.name} quedo en estado ${record.status}; no afirmes que esa accion termino.`;
        });
}

function shouldRetryPlannerWebSearchWithGeneratedQueries(plannerQuery: string, userMessage: string, result: { sources?: Array<{ uri?: string }> }): boolean {
    if ((result.sources?.length ?? 0) > 0) return false;
    const normalizedPlanner = normalizeTextForMatching(plannerQuery);
    const normalizedUser = normalizeTextForMatching(userMessage);
    return Boolean(normalizedPlanner) && normalizedPlanner === normalizedUser;
}

function extractUrlsFromSingleReferenceBlock(block: any): string[] {
    if (!block || block.type !== 'Reference') return [];
    const urls = new Set<string>();
    for (const url of extractRefUrls([block])) urls.add(url);
    const metadataUrl = typeof block?.metadata?.url === 'string' ? block.metadata.url.trim() : '';
    if (metadataUrl) urls.add(metadataUrl);
    return [...urls];
}

function getUrlHostname(url: string): string | null {
    try {
        return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
        return null;
    }
}

function parseAliveVerifiedUrls(verifyContext: string): Set<string> {
    const alive = new Set<string>();
    for (const match of verifyContext.matchAll(/✅\s+(https?:\/\/\S+)\s+→\s+HTTP\s+\d+/g)) {
        alive.add(match[1]!.trim());
    }
    return alive;
}

export function analyzeReferenceUrlDomainChanges(params: {
    originalBlocks: any[];
    finalBlocks: any[];
    verifyContext: string;
    evidenceText: string;
}): { suspicious: boolean; detail: string } {
    const aliveOriginalUrls = parseAliveVerifiedUrls(params.verifyContext);
    const normalizedEvidence = normalizeTextForMatching(params.evidenceText);
    const issues: string[] = [];

    const maxLen = Math.max(params.originalBlocks.length, params.finalBlocks.length);
    for (let i = 0; i < maxLen; i++) {
        const before = params.originalBlocks[i];
        const after = params.finalBlocks[i];
        const beforeUrls = extractUrlsFromSingleReferenceBlock(before);
        const afterUrls = extractUrlsFromSingleReferenceBlock(after);
        if (beforeUrls.length === 0 || afterUrls.length === 0) continue;

        const beforeHosts = new Set(beforeUrls.map(getUrlHostname).filter((value): value is string => Boolean(value)));
        const addedUrls = afterUrls.filter(url => !beforeUrls.includes(url));
        for (const addedUrl of addedUrls) {
            const addedHost = getUrlHostname(addedUrl);
            if (!addedHost) continue;
            if (beforeHosts.has(addedHost)) continue;

            const replacedAliveUrl = beforeUrls.find(url => aliveOriginalUrls.has(url));
            const hostMentionedInEvidence = normalizedEvidence.includes(normalizeTextForMatching(addedHost));
            if (replacedAliveUrl || !hostMentionedInEvidence) {
                issues.push(`[${i}] ${replacedAliveUrl ?? beforeUrls[0]} -> ${addedUrl}`);
            }
        }
    }

    return {
        suspicious: issues.length > 0,
        detail: issues.slice(0, 5).join(' | '),
    };
}

export function shouldBlockPersistentSuspiciousReferenceUrlChangesForTest(suspicious: boolean, generationAttempt: number, maxGenerationAttempts = 2): boolean {
    return suspicious && generationAttempt >= maxGenerationAttempts;
}

export function shouldPromoteEditScopeToReferences(_currentScope: EditScope, _toolCalls: ToolCall[] | null | undefined, _hasReferenceBlocks: boolean): boolean {
    // Scope is intentionally decided by the LLM scope classifier, not by tool names.
    // Reference/search tools can support a body edit without changing the edit target.
    return false;
}

function buildEffectiveMessage(message: string, history: { role: string; content: string }[]): string {
    const trimmed = message.trim();
    if (!trimmed || history.length === 0) return trimmed;

    // Formatear el historial para que el modelo lo distinga claramente del mensaje actual
    const historyLines = history.map(item => {
        const speaker = item.role === 'user' ? '[DIÁLOGO PASADO]' : '[RESPUESTA PASADA]';
        return `${speaker}: ${item.content.trim()}`;
    }).join('\n');

    return `[HISTORIAL RECIENTE - SOLO PARA CONTEXTO ESTÁTICO, NO PARA ACCIÓN]\n${historyLines}\n[/FIN DEL HISTORIAL]\n\nNUEVO MENSAJE ACTUAL DEL USUARIO (DEBES ENFOCARTE ÚNICAMENTE EN ESTO):\n${trimmed}`;
}

function isHistoryRestoreRequest(message: string): boolean {
    const normalized = message.toLowerCase();
    return [
        /restaur/,
        /recuper/,
        /vuelve? a poner/,
        /deja(?:r)? .*como estaba/,
        /deja(?:r)? .*que estaba/,
        /ten[ií]a antes/,
        /versi[oó]n anterior/,
        /historial/,
    ].some(pattern => pattern.test(normalized));
}

function isReferenceRestoreRequest(message: string): boolean {
    const normalized = message.toLowerCase();
    return isHistoryRestoreRequest(normalized) && /(referenc|bibliograf|url|doi|enlace|link)/.test(normalized);
}

function buildHeuristicToolPlan(
    message: string,
    options: { sessionId?: string; availableToolNames?: Set<string> },
): ToolCall[] | null {
    const toolNames = options.availableToolNames ?? new Set<string>();

    if (!options.sessionId || !isHistoryRestoreRequest(message)) return null;

    if (toolNames.has('read_version_blocks')) {
        return [{
            name: 'read_version_blocks',
            args: isReferenceRestoreRequest(message)
                ? { type: 'Reference', limit: 20 }
                : { limit: 20 },
        }];
    }

    if (toolNames.has('list_document_versions')) {
        return [{ name: 'list_document_versions', args: {} }];
    }

    return null;
}

function scoreReferenceBlockForLookup(block: any): number {
    const metadata = block?.metadata && typeof block.metadata === 'object' ? block.metadata : {};
    const text = String(block?.text ?? '').trim();
    let score = 0;
    if (!metadata.author) score += 3;
    if (!metadata.year || metadata.year === 'n.d.' || metadata.year === 's.f.') score += 3;
    if (!metadata.url && !metadata.doi) score += 2;
    if (!metadata.publisher && !metadata.journal) score += 1;
    if (text.length < 160) score += 1;
    if (!/\(\d{4}[a-z]?\)|s\.f\.|n\.d\./i.test(text)) score += 1;
    return score;
}

function selectRelevantReferenceBlocks(_message: string, blocks: any[]): any[] {
    const references = Array.isArray(blocks) ? blocks.filter(block => block?.type === 'Reference') : [];
    // Priorizar solo las referencias con señales de que realmente necesitan lookup externo.
    return references
        .filter(block => scoreReferenceBlockForLookup(block) >= 4)
        .sort((a, b) => scoreReferenceBlockForLookup(b) - scoreReferenceBlockForLookup(a))
        .slice(0, 4);
}

function analyzeReferenceScopeEdit(originalBlocks: any[], finalBlocks: any[], opCount: number): { tooBroad: boolean; detail: string } {
    if (!Array.isArray(originalBlocks) || !Array.isArray(finalBlocks)) {
        return { tooBroad: false, detail: '' };
    }

    let changedBlocks = 0;
    let nonReferenceChanges = 0;
    const maxLen = Math.max(originalBlocks.length, finalBlocks.length);
    for (let i = 0; i < maxLen; i++) {
        if (JSON.stringify(originalBlocks[i] ?? null) === JSON.stringify(finalBlocks[i] ?? null)) continue;
        changedBlocks++;
        const beforeType = String(originalBlocks[i]?.type ?? '');
        const afterType = String(finalBlocks[i]?.type ?? '');
        if (beforeType !== 'Reference' && afterType !== 'Reference') {
            nonReferenceChanges++;
        }
    }

    const referenceCount = originalBlocks.filter((block: any) => block?.type === 'Reference').length;
    const maxReasonableOps = Math.max(referenceCount + 12, 60);
    const tooManyOps = opCount > maxReasonableOps;
    const tooManyNonReferenceChanges = nonReferenceChanges > 8;
    const tooManyTotalChanges = changedBlocks > Math.max(referenceCount + 12, 70);
    const tooBroad = tooManyOps || tooManyNonReferenceChanges || tooManyTotalChanges;

    return {
        tooBroad,
        detail: `ops=${opCount}, referencias=${referenceCount}, bloques cambiados=${changedBlocks}, cambios fuera de referencias=${nonReferenceChanges}`,
    };
}

async function buildPublicReferenceLookupContext(message: string, blocks: any[]): Promise<string> {
    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    // Limit concurrency to 2 to avoid CrossRef 429 rate-limit errors
    const CROSSREF_CONCURRENCY = 2;
    const semaphore = { running: 0 };
    const runWithConcurrencyLimit = async <T>(fn: () => Promise<T>): Promise<T> => {
        while (semaphore.running >= CROSSREF_CONCURRENCY) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        semaphore.running++;
        try {
            return await fn();
        } finally {
            semaphore.running--;
        }
    };

    const lookupResults = await Promise.all(references.map(referenceBlock =>
        runWithConcurrencyLimit(async () => {
            const query = String(referenceBlock.text ?? '').trim();
            if (!query) return null;
            try {
                const match = await searchCrossRefByBibliographicQuery(query);
                if (!match) return null;
                const apa = match.raw ? buildApaFromCrossRef(match.raw) : '';
                return [
                    `Referencia consultada: ${query}`,
                    `Coincidencia encontrada: ${match.title}`,
                    `Autores: ${match.authors}`,
                    `Año: ${match.year}`,
                    `Fuente: ${match.source || 'N/A'}`,
                    `DOI: ${match.doi ?? 'N/A'}`,
                    `URL verificada: ${match.url ?? 'N/A'}`,
                    apa ? `Referencia APA sugerida: ${apa}` : '',
                ].filter(Boolean).join('\n');
            } catch (error) {
                warn('public reference lookup failed:', error);
                return null;
            }
        })
    ));

    const entries = lookupResults.filter((entry): entry is string => Boolean(entry));
    if (entries.length === 0) return '';

    return `\n\nRESULTADOS DE VERIFICACIÓN BIBLIOGRÁFICA PÚBLICA (Crossref):\n${entries.join('\n\n')}\n\nREGLA CRÍTICA: Usa estos DOI o URLs solo si aparecen explícitamente arriba. Si no hay DOI o URL verificada, no la inventes.`;
}

async function buildReferenceLookupContext(message: string, blocks: any[], apiKey?: string, disableEnrichment: boolean = false): Promise<string> {
    if (!Array.isArray(blocks) || blocks.length === 0) return '';

    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    if (apiKey?.trim() && !isGeminiSearchCooldownActive()) {
        const referenceQueries = references
            .map(referenceBlock => String(referenceBlock.text ?? '').trim())
            .filter(Boolean)
            .slice(0, 4);

        // 120s timeout global para las busquedas de referencias (previene hangs indefinidos en el loop principal)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120_000);

        try {
            const contexts = await Promise.all(referenceQueries.map(async query => {
                try {
                    const { result, mode } = await performWebSearch(query, apiKey);
                    return buildWebSearchContext(result, mode);
                } catch (error) {
                    const message = String((error as any)?.message ?? error ?? 'error');
                    warn(`reference web lookup failed: ${message}`);
                    return '';
                }
            }));

            const joined = contexts.filter(Boolean).join('\n\n');
            if (joined) return joined;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    if (disableEnrichment) return '';
    return buildPublicReferenceLookupContext(message, blocks);
}

// ── Edit scope: sección específica vs documento completo ──────────────────────

/** Extrae el número de ítems a conservar del mensaje del usuario, si está presente. */

type LongFormSubagentSection = {
    id: string;
    agentName: string;
    role: string;
    heading: string;
    targetWords: number;
    task: string;
};

type LongFormSubagentPlan = {
    enabled: boolean;
    pages: number;
    totalWords: number;
    rationale?: string;
    sections: LongFormSubagentSection[];
};

const DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS = 90_000;
const DEFAULT_SUBAGENT_SECTION_MAX_RETRIES = 2;
const DEFAULT_SUBAGENT_MAX_CONCURRENCY = 2;

function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
    return Math.floor(numeric);
}

function withTimeout<T>(promise: Promise<T> | T, timeoutMs: number, label: string): Promise<T> {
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

function toPlainObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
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
    const totalWords = clampPageCount(pages) * 450;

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

    // Ajustar objetivo total a la suma de subtareas generadas por la IA.
    const normalizedTotalWords = sections.reduce((sum, section) => sum + section.targetWords, 0);

    return {
        enabled: true,
        pages,
        totalWords: normalizedTotalWords,
        rationale: typeof root.rationale === 'string' ? root.rationale.trim() : undefined,
        sections,
    };
}

async function inferLongFormSubagentPlanWithAi(params: {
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
        'Eres un planner de subagentes para redacción académica.',
        'Tu tarea:',
        '1) Detectar si el usuario pidió explícitamente escribir una cantidad de páginas/cuartillas/pages en el mensaje actual.',
        '2) Si NO lo pidió, responde JSON con enabled=false.',
        '3) Si SÍ lo pidió, responde JSON con enabled=true, pages (número), rationale y subagents.',
        '4) En subagents, crea agentes con: id, agentName, role, heading, task, targetWords.',
        'Reglas:',
        '- No inventes fuentes ni datos verificables.',
        '- No asumas tareas de referencias/citas salvo que el mensaje actual lo pida explícitamente.',
        '- targetWords debe sumar una extensión coherente con pages.',
        '- Responde SOLO JSON sin markdown.',
        'Formato JSON:',
        '{"enabled":true|false,"pages":5,"rationale":"...","subagents":[{"id":"...","agentName":"...","role":"writer","heading":"...","task":"...","targetWords":500}]}'
    ].join('\n');

    const prompt = [
        plannerInstructions,
        `Mensaje del usuario: ${params.userMessage}`,
        `Título/contexto del documento: ${params.docTitle || 'N/A'}`,
    ].join('\n');

    const systemPrompt = plannerSkill?.metadata.system ?? 'Devuelve exclusivamente JSON válido para orquestación de subagentes.';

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
        });

        const parsed = parseJsonObject(raw);
        return normalizeLongFormSubagentPlan(parsed);
    } catch (error) {
        warn('inferLongFormSubagentPlanWithAi failed:', error);
        return null;
    }
}

async function generateWithProvider(params: {
    provider: string | undefined;
    prompt: string;
    systemPrompt: string;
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
}): Promise<string> {
    const llm = createProvider({
        type: params.provider,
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
    });
    return llm.complete(params.systemPrompt, [{ role: 'user', content: params.prompt }], { signal: params.signal });
}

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
    const systemPrompt = findSkill('section_writer')?.body ?? 'Eres un redactor académico experto en APA 7. Escribe texto formal, coherente y sin relleno. Por defecto usa citas parentéticas (Autor, Año); usa narrativa solo si el usuario lo exige. Para tres o más autores usa et al. desde la primera cita.';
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
        thought: `Subagente planner: plan de ${plan.pages} páginas (~${plan.totalWords} palabras) listo. RunID: ${runtimeRecord.runId}`,
    });

    let cursor = 0;
    const runNextSection = async (): Promise<void> => {
        const currentIndex = cursor;
        cursor += 1;
        if (currentIndex >= plan.sections.length) return;

        const section = plan.sections[currentIndex];
        const sectionPrompt = buildSectionPrompt(section, topic, params.userMessage, params.toolContextStr);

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
                        ? `Subagente writer (${section.heading}) falló de forma definitiva: ${message}`
                        : `Subagente writer (${section.heading}) falló (reintento automático): ${message}`,
                });

                if (terminal) {
                    failedSections += 1;
                    chunks[currentIndex] = [
                        `## ${section.heading}`,
                        '[Sección incompleta por error de generación automática. Conserva estructura y continúa el documento.]',
                    ].join('\n');
                }
            }
        }

        if (!completed && !chunks[currentIndex]) {
            failedSections += 1;
            chunks[currentIndex] = [
                `## ${section.heading}`,
                '[Sección incompleta por error de generación automática. Conserva estructura y continúa el documento.]',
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

/**
 * Detecta la sección objetivo del mensaje usando una llamada LLM minimal.
 * Inspirado en la detección semántica de intención de Claude Code.
 *
 * Gate: solo se invoca cuando el mensaje es corto (<350 chars) y el doc tiene >20 bloques.
 * Si la llamada LLM falla o excede el timeout de 2s → fallback a 'full'.
 *
 * @param message Mensaje del usuario
 * @param blockCount Cantidad de bloques del documento actual
 * @param callModel Función para llamar al modelo (ya configurada en el request handler)
 */
async function classifyEditScopeLLM(
    message: string,
    blockCount: number,
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>,
): Promise<EditScope> {
    // Documents with a trivial number of blocks do not need section narrowing.
    if (blockCount <= 20) return 'full';

    const VALID_SCOPES: EditScope[] = ['full', 'references', 'abstract', 'introduction', 'conclusion'];

    const systemPrompt = [
        'Eres un clasificador semantico de alcance editorial.',
        'Responde UNICAMENTE con una de estas palabras: full, references, abstract, introduction, conclusion.',
        '',
        'GUIA PARA CADA SCOPE:',
        '- full: modificaciones en el cuerpo del documento (parrafos, tablas, figuras, titulos, notas al pie, etc.) o en multiples secciones. Es la opcion por defecto — si tienes duda, elige full.',
        '- references: SOLO cuando el usuario pide editar directamente los bloques de la bibliografia final (Reference blocks). Ej: "corrige el formato APA de las referencias", "normaliza los DOIs".',
        '- abstract: SOLO cuando el usuario pide editar especificamente el resumen/abstract del documento.',
        '- introduction: SOLO cuando el usuario pide editar especificamente la introduccion.',
        '- conclusion: SOLO cuando el usuario pide editar especificamente la conclusion.',
        '',
        'EJEMPLOS CLAVE:',
        '"cambia la nota al pie de la tabla" → full (es editar metadata de Table, no la bibliografia)',
        '"en la tabla, reemplaza Elaboracion propia por citas" → full',
        '"corrige las referencias bibliograficas" → references',
        '"arregla el resumen" → abstract',
        'Si el mensaje menciona "tabla", "nota al pie", "Figura", "Heading" o cualquier bloque que no sea Reference/Abstract/Introduccion/Conclusion: elige full.',
    ].join('\n');
    const prompt = `Mensaje completo del usuario:\n${message}\n\nCual es el alcance principal de edicion? Responde una sola palabra.`;

    try {
        const result = await callModel(systemPrompt, prompt, AbortSignal.timeout(CLASSIFY_SCOPE_TIMEOUT_MS));
        const clean = result.trim().toLowerCase().replace(/[^a-z]/g, '') as EditScope;
        return VALID_SCOPES.includes(clean) ? clean : 'full';
    } catch {
        return 'full';
    }
}

export async function classifyTaskTypeLLM(
    message: string,
    hasDocument: boolean,
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>,
): Promise<TaskType> {
    if (!hasDocument) return 'general_query';

    const VALID_TYPES: TaskType[] = ['simple_edit', 'document_review', 'general_query'];
    const systemPrompt = [
        'Eres un clasificador semantico de intencion para un editor de documentos.',
        'Responde UNICAMENTE con una de estas etiquetas: simple_edit, document_review, general_query.',
        '',
        'document_review: el usuario quiere leer, evaluar, auditar, analizar, resumir o comparar el documento y recibir un informe, sin pedir que el documento sea modificado.',
        'simple_edit: el usuario pide cambiar, corregir, reemplazar, agregar, eliminar, reescribir o formatear contenido del documento.',
        'general_query: no hay una tarea sobre el documento cargado.',
        '',
        'Si el usuario pide solo un informe o analisis, elige document_review aunque el documento este cargado.',
        'Si hay duda entre revisar y editar, elige document_review salvo que haya una orden clara de modificar el documento.',
    ].join('\n');
    const prompt = `Mensaje completo del usuario:\n${message}\n\nQue tipo de tarea es? Responde una sola etiqueta.`;

    try {
        const result = await callModel(systemPrompt, prompt, AbortSignal.timeout(CLASSIFY_SCOPE_TIMEOUT_MS));
        const clean = result.trim().toLowerCase().replace(/[^a-z_]/g, '') as TaskType;
        return VALID_TYPES.includes(clean) ? clean : classifyTaskType(message, 'full', false, hasDocument);
    } catch {
        return classifyTaskType(message, 'full', false, hasDocument);
    }
}

export function resolveChatModeTaskState(params: {
    chatMode?: unknown;
    classifiedTaskType: TaskType;
    intentMessageBase: string;
}): {
    requestedChatMode: 'plan' | 'edit';
    taskType: TaskType;
    reviewOnly: boolean;
    planOnly: boolean;
    intentMessage: string;
} {
    const requestedChatMode = params.chatMode === 'plan' ? 'plan' : 'edit';
    const planOnly = requestedChatMode === 'plan';
    const taskType = planOnly ? 'planning_edit' : params.classifiedTaskType;
    return {
        requestedChatMode,
        planOnly,
        taskType,
        reviewOnly: planOnly || taskType === 'document_review',
        intentMessage: planOnly
            ? `${params.intentMessageBase}\n\n[Modo Plan activo: investiga, lee el documento y elabora un plan de edicion accionable para aprobacion. No modifiques el documento ni emitas operaciones de edicion todavia. Cierra preguntando si el usuario aprueba pasar al modo Edit para ejecutar el plan.]`
            : params.intentMessageBase,
    };
}

export async function reconcileToolPlanWithAi(params: {
    message: string;
    plannedCalls: ToolCall[] | null | undefined;
    hasReferenceBlocks: boolean;
    hasDocument: boolean;
    editScope: EditScope;
    availableToolNames: Set<string>;
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
}): Promise<ToolCall[] | null> {
    const rawPlannedCalls = params.plannedCalls ?? [];
    const structurallyValidCalls = normalizePlannedCalls(rawPlannedCalls) ?? [];
    const droppedInvalidCalls = structurallyValidCalls.length !== rawPlannedCalls.length;

    if (!params.hasDocument) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    if (!params.hasReferenceBlocks) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    if (
        !params.availableToolNames.has('correct_references')
        && !params.availableToolNames.has('check_link_connectivity')
        && !params.availableToolNames.has('audit_all_links')
        && !params.availableToolNames.has('verify_reference_content_APA7')
        && !params.availableToolNames.has('fetch_batch_references')
        && !params.availableToolNames.has('correct_in_text_citations')
        && !params.availableToolNames.has('audit_in_text_citations')
        && !params.availableToolNames.has('web_search')
    ) {
        return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    }

    const inspectionOnlyToolNames = new Set(['grep_search', 'search_document', 'read_blocks']);
    const asksForReviewSignals = structurallyValidCalls.some(call =>
        ['web_search', 'check_link_connectivity', 'audit_all_links', 'verify_reference_content_APA7', 'fetch_batch_references', 'correct_references', 'correct_in_text_citations', 'audit_in_text_citations'].includes(call.name),
    );
    const shouldValidatePlan = droppedInvalidCalls
        || structurallyValidCalls.length === 0
        || structurallyValidCalls.every(call => inspectionOnlyToolNames.has(call.name))
        || asksForReviewSignals
        || params.editScope === 'references';
    if (!shouldValidatePlan) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    const heavyToolFilterPrompt = [
        'Antes de ejecutar el plan, filtra semanticamente las herramientas planeadas. Devuelve keepToolNames con solo los nombres exactos del plan que si deben ejecutarse.',
        'correct_references, correct_in_text_citations y audit_in_text_citations son herramientas pesadas globales. Mantenerlas solo si revisar/corregir bibliografia o citas existentes es objetivo principal, no si las citas/referencias son apoyo para redactar contenido nuevo.',
        'Si la tarea puede resolverse como una sustitucion textual local y segura en un tipo de bloque concreto, prefiere una edicion local con edit_document o el editor principal (patch_text) en vez de una herramienta pesada global.',
        'CASO CONCRETO: Si el usuario pide modificar la nota al pie de una tabla (metadata.note de bloques Table), usa SIEMPRE edit_document con patch_text o deja que el editor principal lo haga con replace_text — NUNCA actives correct_references para esto.',
    ].join(' ');

    const systemPrompt = [
        heavyToolFilterPrompt,
        'Eres un validador de suficiencia para planes de herramientas en un editor académico.',
        'Tu tarea es decidir si el plan actual es suficiente, si sobran herramientas pesadas y si faltan herramientas para verificar referencias y URLs correctamente.',
        'correct_references: corrige y normaliza la lista de referencias existentes en APA 7 usando evidencia ya obtenida.',
        'edit_document: aplica cambios locales exactos al documento. Para sustituciones textuales simples y seguras en referencias, devuelve localTextPatch con search, replace y blockType.',
        'correct_in_text_citations: corrige citas intratextuales existentes en APA 7 usando como fuente de verdad la bibliografia final.',
        'audit_in_text_citations: audita citas intratextuales existentes contra la bibliografia final y reporta correspondencias faltantes o ambiguas.',
        'audit_all_links: extrae automaticamente las URLs/DOIs de las referencias del documento y verifica solo conectividad HTTP. No valida APA 7 ni contenido.',
        'fetch_batch_references: lee por lotes el contenido real de las referencias del documento para barridos generales.',
        'Regla de alcance: para barridos generales usa audit_all_links solo si necesitas links activos/caidos y fetch_batch_references si necesitas contenido/metadatos. Reserva check_link_connectivity y verify_reference_content_APA7 para URLs o blockIndices concretos.',
        'check_link_connectivity: verifica si las URLs o DOIs presentes en las referencias existentes responden o están caídos. No valida autor, año, título, formato APA 7 ni correspondencia semántica.',
        'verify_reference_content_APA7: lee el contenido real de URLs o bloques Reference concretos y permite contrastar si la fuente enlazada coincide con el autor, título, año, tema o documento que se está citando. No encuentra fuentes nuevas por sí sola.',
        'web_search: busca fuentes nuevas en internet cuando el usuario pide evidencia externa, fuentes reales, referencias nuevas o contenido nuevo sustentado con citas, especialmente si no hay una URL o bloque Reference concreto.',
        'Interpretacion obligatoria: si los resultados dicen "BARRIDO COMPLETADO CON LIMITACIONES", "No se encontraron URLs o DOIs", errores, redirects o mismatch, no cierres afirmando que todas las referencias cumplen APA 7; reporta pendientes y cobertura parcial.',
        'Si ya estás en una tarea de validación o corrección semántica de referencias con check_link_connectivity, web_search, verify_reference_content_APA7 o correct_references, NO agregues grep_search, search_document ni read_blocks: esas herramientas no aportan a esa fase.',
        'Si el usuario pide agregar referencias nuevas, buscar fuentes nuevas o redactar contenido nuevo con citas/referencias APA, web_search debe cubrir la búsqueda externa; NO actives correct_references salvo que también pida revisar o corregir la bibliografía existente.',
        'Decide por intención semántica completa del mensaje, no por palabras sueltas.',
        'Activa correct_references solo cuando el usuario realmente quiera que se apliquen cambios en la bibliografía existente; si solo quiere diagnóstico o auditoría, no la actives.',
        'NUNCA actives correct_references cuando el usuario pida editar notas al pie de tablas, figuras, o cualquier metadata.note/note de un bloque que no sea Reference. Ej: "cambia la nota de la tabla" → no uses correct_references; el editor principal debe usar patch_text o replace_text sobre el metadata.note del bloque Table.',
        'Si el mensaje menciona "tabla", "nota al pie", "nota de la tabla" o "Nota.", la operación es sobre bloques Table, NO sobre bloques Reference — no actives correct_references ni correct_in_text_citations.',
        'Si el usuario pide leer el contenido de fuentes concretas, verificar que una referencia existente sí trate del tema citado, o comprobar que una URL concreta apunte al documento correcto, verify_reference_content_APA7 es obligatoria.',
        'Si el usuario pide solo comprobar accesibilidad de enlaces, check_link_connectivity puede bastar; si pide validación semántica del destino, check_link_connectivity por sí sola es insuficiente.',
        'Si el plan solo inspecciona el documento pero no verifica externamente URLs o destinos cuando el usuario lo pidió, el plan es insuficiente.',
        'Si el usuario pide validar o corregir la correspondencia entre citas intratextuales y referencias finales, decide si hacen falta correct_in_text_citations y/o audit_in_text_citations.',
        'Cuando el objetivo combine validacion de fuentes/referencias con cumplimiento APA 7 del contenido citado, el plan debe cubrir ambos niveles: bibliografia final y citas intratextuales. No basta con correct_references.',
        'Devuelve exclusivamente JSON valido con esta forma: {"keepToolNames":["tool_name"],"needWebSearch":true|false,"needVerifyLinks":true|false,"needVerifyReferenceContent":true|false,"needCorrectReferences":true|false,"needCorrectInTextCitations":true|false,"needAuditInTextCitations":true|false,"localTextPatch":{"search":"texto exacto","replace":"texto reemplazo","blockType":"Reference"}|null}.',
    ].join(' ');
    const prompt = [
        'Devuelve ademas keepToolNames con los nombres de herramientas ya planeadas que si deben ejecutarse.',
        `Mensaje del usuario: ${JSON.stringify(params.message)}`,
        `Edit scope detectado: ${params.editScope}`,
        `Herramientas ya planeadas: ${JSON.stringify(structurallyValidCalls.map(call => call.name))}`,
        'Decide si faltan herramientas para que el plan quede completo.',
    ].join('\n');

    try {
        const raw = await params.callModel(systemPrompt, prompt, AbortSignal.timeout(PLANNER_RECONCILIATION_TIMEOUT_MS));
        const parsed = robustJsonParse(
            extractJsonObject(sanitizeJsonControlChars(raw)),
            jsonrepair,
        ) as {
            needWebSearch?: boolean;
            needCorrectReferences?: boolean;
            needCorrectInTextCitations?: boolean;
            needAuditInTextCitations?: boolean;
            needVerifyLinks?: boolean;
            needVerifyReferenceContent?: boolean;
            keepToolNames?: string[];
            localTextPatch?: { search?: unknown; replace?: unknown; blockType?: unknown } | null;
        } | null;
        if (!parsed) {
            return buildReferenceReconciliationFallback({
                message: params.message,
                editScope: params.editScope,
                availableToolNames: params.availableToolNames,
            }, structurallyValidCalls);
        }

        const keepNames = Array.isArray(parsed.keepToolNames)
            ? new Set(parsed.keepToolNames.filter((name): name is string => typeof name === 'string'))
            : null;
        let reconciled = keepNames
            ? structurallyValidCalls.filter(call => keepNames.has(call.name))
            : [...structurallyValidCalls];
        const localTextPatchPlan = parsed.localTextPatch && params.availableToolNames.has('edit_document')
            ? buildLocalReferenceTextPatchPlanForTest(parsed.localTextPatch)
            : null;
        if (localTextPatchPlan) return localTextPatchPlan;
        reconciled = reconciled.filter(call =>
            call.name !== 'check_link_connectivity' || hasNonEmptyStringArrayArg(call, 'urls')
        );
        if (params.availableToolNames.has('fetch_batch_references')) {
            reconciled = reconciled.filter(call => {
                if (call.name !== 'verify_reference_content_APA7') return true;
                const args = (call.args && typeof call.args === 'object') ? call.args : {};
                const hasBlockIndices = Array.isArray(args.blockIndices) && args.blockIndices.length > 0;
                const hasUrls = Array.isArray(args.urls) && args.urls.some(url => typeof url === 'string' && url.trim());
                // Fix #3: mantener verify_reference_content_APA7 si tiene query específica
                // (validación semántica dirigida), incluso sin blockIndices/urls explícitos.
                // Una query es "específica" si contiene año, datos numéricos, o términos
                // de búsqueda concretos (no solo el mensaje del usuario repetido).
                const queryStr = typeof args.query === 'string' ? args.query.trim() : '';
                const hasSpecificQuery = queryStr
                    && queryStr !== 'Verificar correspondencia APA 7 y contenido web'
                    && queryStr !== 'undefined'
                    && (
                        /\b(19|20)\d{2}\b/.test(queryStr) // año específico
                        || /[\$%][\d.,]+|[\d.,]+\s*(COP|USD|EUR|millones|billones|por ciento)/i.test(queryStr) // dato numérico
                        || (queryStr.length < 100 && /\b(extraer|confirmar|validar|verificar|cifra|dato|estadística|ticket)\b/i.test(queryStr)) // query corta con verbo de validación
                    );
                return hasBlockIndices || hasUrls || hasSpecificQuery;
            });
        }
        const plannedNames = new Set(reconciled.map(call => call.name));

        if (parsed.needWebSearch && params.availableToolNames.has('web_search') && !plannedNames.has('web_search')) {
            // Fix #5: No pasar el mensaje completo del usuario como query de búsqueda web.
            // Si el mensaje es una instrucción meta (ej. "verifica que..."), una query vacía
            // activa la generación de queries por LLM en executeTool, que produce resultados mucho
            // más relevantes que buscar la instrucción literal.
            reconciled.push({ name: 'web_search', args: {} });
            plannedNames.add('web_search');
        }
        if (parsed.needVerifyLinks) {
            if (params.availableToolNames.has('audit_all_links') && !plannedNames.has('audit_all_links')) {
                reconciled.push({ name: 'audit_all_links', args: {} });
                plannedNames.add('audit_all_links');
            }
        }
        if (
            parsed.needVerifyReferenceContent
            && params.availableToolNames.has('fetch_batch_references')
            && !plannedNames.has('fetch_batch_references')
        ) {
            reconciled.push({ name: 'fetch_batch_references', args: { query: params.message, startIndex: 0, limit: 10 } });
            plannedNames.add('fetch_batch_references');
        } else if (
            parsed.needVerifyReferenceContent
            && params.availableToolNames.has('verify_reference_content_APA7')
            && !plannedNames.has('verify_reference_content_APA7')
        ) {
            reconciled.push({ name: 'verify_reference_content_APA7', args: { query: params.message, urls: [] } });
            plannedNames.add('verify_reference_content_APA7');
        }
        if (parsed.needCorrectReferences && params.availableToolNames.has('correct_references') && !plannedNames.has('correct_references')) {
            reconciled.push({ name: 'correct_references', args: {} });
            plannedNames.add('correct_references');
        }
        if (parsed.needCorrectInTextCitations && params.availableToolNames.has('correct_in_text_citations') && !plannedNames.has('correct_in_text_citations')) {
            reconciled.push({ name: 'correct_in_text_citations', args: {} });
            plannedNames.add('correct_in_text_citations');
        }
        if (parsed.needAuditInTextCitations && params.availableToolNames.has('audit_in_text_citations') && !plannedNames.has('audit_in_text_citations')) {
            reconciled.push({ name: 'audit_in_text_citations', args: {} });
            plannedNames.add('audit_in_text_citations');
        }

        const hasSemanticReferenceWork = params.editScope === 'references' && reconciled.some(call =>
            ['check_link_connectivity', 'audit_all_links', 'web_search', 'verify_reference_content_APA7', 'fetch_batch_references', 'correct_references', 'correct_in_text_citations', 'audit_in_text_citations'].includes(call.name),
        );
        if (hasSemanticReferenceWork) {
            return reconciled.filter(call => !inspectionOnlyToolNames.has(call.name));
        }

        return reconciled.length > 0 ? reconciled : null;
    } catch (error) {
        warn('reconcileToolPlanWithAi failed, using conservative fallback:', error);
        return buildReferenceReconciliationFallback({
            message: params.message,
            editScope: params.editScope,
            availableToolNames: params.availableToolNames,
        }, structurallyValidCalls);
    }
}

export async function buildNoToolsRetryHintWithAi(params: {
    message: string;
    hasDocument: boolean;
    blockCount?: number;
    availableToolNames: Set<string>;
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
}): Promise<string | null> {
    const canReadDocument = params.hasDocument && (
        params.availableToolNames.has('read_blocks')
        || params.availableToolNames.has('search_document')
        || params.availableToolNames.has('grep_search')
    );
    const canSearchWeb = params.availableToolNames.has('web_search');
    if (!canReadDocument && !canSearchWeb) return null;

    const systemPrompt = [
        'Eres un validador de recuperación para un planner que devolvió cero herramientas.',
        'Debes decidir si conviene reintentar el planner con un recordatorio sobre lectura del documento, búsqueda web o ambos.',
        'Razona por intención del usuario y suficiencia del plan, no por palabras sueltas.',
        'REGLA CLAVE: Si el documento tiene mas de 60 bloques, el editor principal solo recibe un indice resumido (TOC) y NO puede ver el contenido real de los bloques. En ese caso, si el usuario pide cualquier edicion, el planner DEBE incluir herramientas de lectura (grep_search, search_document o read_blocks). Siempre elige retry:true y needDocumentRead:true en ese escenario.',
        'Devuelve exclusivamente JSON válido con esta forma: {"retry":true|false,"needDocumentRead":true|false,"needWebSearch":true|false}.',
    ].join(' ');
    const prompt = [
        `Mensaje del usuario: ${JSON.stringify(params.message)}`,
        `Hay documento disponible: ${params.hasDocument ? 'sí' : 'no'}`,
        `Cantidad de bloques: ${params.blockCount ?? 'desconocida'}${params.blockCount && params.blockCount > 60 ? ' (MODO LAZY — el editor solo ve un indice TOC, no el contenido real)' : ''}`,
        `Herramientas disponibles: ${JSON.stringify(Array.from(params.availableToolNames).sort())}`,
        'El planner devolvió []. Decide si un reintento con recordatorio sería útil.',
    ].join('\n');

    try {
        const raw = await params.callModel(systemPrompt, prompt, AbortSignal.timeout(PLANNER_RECONCILIATION_TIMEOUT_MS));
        const parsed = robustJsonParse(
            extractJsonObject(sanitizeJsonControlChars(raw)),
            jsonrepair,
        ) as { retry?: boolean; needDocumentRead?: boolean; needWebSearch?: boolean } | null;
        if (!parsed?.retry) return null;

        const hintParts: string[] = [];
        if (parsed.needWebSearch && canSearchWeb) {
            hintParts.push('incluye `web_search` si necesitas verificar datos externos, URLs o destinos fuera del documento');
        }
        if (parsed.needDocumentRead && canReadDocument) {
            hintParts.push('incluye `read_blocks`, `search_document` o `grep_search` si necesitas inspeccionar el contenido real del documento');
        }
        if (hintParts.length === 0) return null;

        return `\n\n[HINT PLANNER: No devuelvas [] si todavía falta evidencia para completar la tarea; ${hintParts.join(' y ')}.]`;
    } catch (error) {
        warn('buildNoToolsRetryHintWithAi failed, skipping planner retry hint:', error);
        return null;
    }
}

/**
 * Aplica una lista de operaciones quirúrgicas sobre el array de bloques.
 * Las ops se aplican en ORDEN SECUENCIAL: cada índice corresponde al estado del array
 * DESPUÉS de haber aplicado todas las ops anteriores — igual que le indica el prompt a la IA.
 *
 * Operaciones soportadas:
 *   - {op:"modify", index:N, block:{...}}  — reemplaza el bloque en posición N
 *   - {op:"delete", index:N}               — elimina el bloque en posición N
 *   - {op:"insert", after:N, block:{...}}  — inserta después de N (-1 = al inicio)
 *   - {op:"move", from:N, to:N}            — mueve el bloque de `from` a `to`
 */
// Extrae todo el texto plano de un bloque (recursivo, para búsqueda por contenido)
function normalizeUnicode(text: string): string {
    return text
        .replace(/“/g, '"')   // left double quote  "
        .replace(/”/g, '"')   // right double quote "
        .replace(/‘/g, "'")   // left single quote  '
        .replace(/’/g, "'")   // right single quote '
        .replace(/–/g, '-')   // en dash
        .replace(/—/g, '-')   // em dash
        .replace(/ /g, ' ')   // non-breaking space
        .replace(/­/g, '')    // soft hyphen
        .replace(/…/g, '...') // horizontal ellipsis
        .replace(/•/g, '-')   // bullet
        .replace(/·/g, '-')   // middle dot
        .replace(/​/g, '')    // zero-width space
        .replace(/﻿/g, '');   // BOM/zero-width no-break space
}

function extractBlockTextForSearch(obj: any): string {
    if (typeof obj === 'string') return normalizeUnicode(obj);
    if (Array.isArray(obj)) return obj.map(extractBlockTextForSearch).join(' ');
    if (obj && typeof obj === 'object') return Object.values(obj).map(extractBlockTextForSearch).join(' ');
    return '';
}

/**
 * Normaliza espaciado en texto generado por LLMs que "olvidan" espacios
 * alrededor de números, comas, paréntesis y otros signos.
 *
 * Corrige patrones como:
 *   "para2026"    → "para 2026"    (letra + dígito)
 *   "en9 países"  → "en 9 países"  (letra + dígito)
 *   ",2024)"      → ", 2024)"      (coma + dígito)
 *   ",El Colomb"  → ", El Colomb"  (coma + letra)
 *   "9países"     → "9 países"     (dígito + letra)
 *
 * Es conservadora: no toca puntos decimales (215.310), URLs, ni signos
 * que ya tienen espacio alrededor.
 */
function normalizeSpacing(text: string): string {
    return normalizeSharedSpacing(text);
}

export const normalizeSpacingForTest = normalizeSpacing;
export const normalizeBlocksSpacingForTest = normalizeBlocksSpacing;

/* spacing normalization is applied generically in normalizeBlocksSpacing. */
function _unusedSpacingNormalizationOnlyRequest(_message: string): boolean {
    const lower = '';
    const asksSpacingNormalization = false
        || false
        || false
        || false
        || false
        || false
        || false
        || false
        || false;
    const forbidsBroaderChanges = lower.includes('no modifiques el contenido')
        || lower.includes('sin modificar ninguna otra parte')
        || lower.includes('solo la eliminación del espacio tras la coma')
        || lower.includes('solo la eliminacion del espacio tras la coma')
        || lower.includes('solo espacios')
        || lower.includes('solo corrige espacios')
        || lower.includes('solo normaliza espacios');
    return asksSpacingNormalization && forbidsBroaderChanges;
}

function normalizeDocumentSpacingText(text: string): string {
    return normalizeSharedDecimalCommaSpacing(text);
}

function normalizeDocumentSpacingBlocks(blocks: any[]): { blocks: any[]; changedCount: number } {
    const skipKeys = new Set(['url', 'doi', 'href', 'src', 'id', 'chartSpec', 'commentIds', 'type']);
    let changedCount = 0;
    const walk = (value: unknown, key: string | number | null): unknown => {
        if (typeof value === 'string') {
            if (typeof key === 'string' && skipKeys.has(key)) return value;
            const normalized = normalizeDocumentSpacingText(value);
            if (normalized !== value) changedCount++;
            return normalized;
        }
        if (Array.isArray(value)) return value.map(item => walk(item, null));
        if (value && typeof value === 'object') {
            const out: Record<string, unknown> = {};
            for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
                out[childKey] = walk(childValue, childKey);
            }
            return out;
        }
        return value;
    };
    return { blocks: blocks.map(block => walk(block, null)), changedCount };
}

export const normalizeDocumentSpacingTextForTest = normalizeDocumentSpacingText;
export const normalizeDocumentSpacingBlocksForTest = normalizeDocumentSpacingBlocks;

function isDecimalCommaSpacingPatch(search: string, replace: string): boolean {
    const decimalTokenRe = /\d+,\s*\d+\s*%?/gu;
    const searchTokens = Array.from(search.matchAll(decimalTokenRe), match => normalizeDocumentSpacingText(match[0]).replace(/\s+/g, ''));
    const replaceTokens = Array.from(replace.matchAll(decimalTokenRe), match => normalizeDocumentSpacingText(match[0]).replace(/\s+/g, ''));
    if (searchTokens.length === 0 || replaceTokens.length === 0) return false;
    return searchTokens.length === replaceTokens.length && searchTokens.every((token, index) => token === replaceTokens[index]);
}

export function formatReviewReportForChat(text: string): string {
    let result = fixMarkdownTablesInText(text.replace(/\r\n/g, '\n')).trim();
    if (!result) return result;

    result = result
        .replace(/(FORMULACI[ÓO]N DE PROYECTOS)(A continuaci[óo]n)/i, '$1\n\n$2')
        .replace(/(DOCUMENTO [^\n]{1,140}? vs\. GU[ÍI]A [^\n]{1,180}?)(A continuaci[óo]n)/i, '$1\n\n$2')
        .replace(/([^\n#])\s*(#{1,6}\s*\d)/g, '$1\n\n$2')
        .replace(/(^|\n)(#{1,6})(?=[^#\s])/g, '$1$2 ')
        .replace(/([.!?])(\s*\d+\.\s+[A-ZÁÉÍÓÚÑ])/g, '$1\n\n$2')
        .replace(/\s*✓\s*---/g, ' ✓\n\n')
        .replace(/(^|\n)\s*---\s*(?=\n|$)/g, '$1\n')
        .replace(/(^|\n)(#{3,4}\s+[^\n*]+)\*\*/g, '$1$2')
        .replace(/(^|\n)(\d+\.\d+(?:\.\d+)?\s+[^\n:]{2,120}:?)/g, '$1#### $2')
        .replace(/(^|\n)(\d+\.\s+[A-ZÁÉÍÓÚÑ][^\n:]{2,120})/g, '$1### $2')
        .replace(
            /(^|\n)(#{3,4}\s+\d+(?:\.\d+)*\.?\s+[^\n:]{3,140}?)(Omisiones?:|Elementos?\s+sobrantes?:|Posible discrepancia[^:\n]*:|Formato\/Jerarqu[ií]a:|Contenido general conforme\.|Jerarqu[ií]a:|Conforme\.)/g,
            '$1$2\n\n$3',
        )
        .replace(
            /(^|\n)(Omisiones?|Omisión|Elementos?\s+sobrantes?|Elemento sobrante|Posible discrepancia[^:\n]*|Formato\/Jerarqu[ií]a|Contenido general conforme|Jerarqu[ií]a|Conforme):\*\*/g,
            '$1**$2:**',
        )
        .replace(
            /(^|\n)(Omisiones?|Omisión|Elementos?\s+sobrantes?|Elemento sobrante|Posible discrepancia[^:\n]*|Formato\/Jerarqu[ií]a|Contenido general conforme|Jerarqu[ií]a|Conforme):\s*/g,
            '$1**$2:**\n\n',
        )
        .replace(/\n{3,}/g, '\n\n');

    const lines = result.split('\n');
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*N\.º\tTipo\tSecci[oó]n\tDescripci[oó]n\s*$/i.test(line)) {
            out.push('| N.º | Tipo | Sección | Descripción |');
            out.push('|---|---|---|---|');
            i++;
            while (i < lines.length && /^\s*\d+\t/.test(lines[i])) {
                const cells = lines[i].split('\t').map(cell => cell.trim());
                out.push(`| ${cells[0] ?? ''} | ${cells[1] ?? ''} | ${cells[2] ?? ''} | ${cells.slice(3).join(' ')} |`);
                i++;
            }
            i--;
        } else {
            out.push(line);
        }
    }

    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Aplica normalizeSpacing a todos los campos de texto de los bloques,
 * preservando URLs, DOIs y campos técnicos que no deben modificarse.
 * Los bloques de tipo Reference se omiten completamente: tienen notación
 * APA7 técnica (B2C, 2(1), DOIs, códigos de artículo) que la heurística
 * de espaciado corrompería. Esos bloques tienen su propio corrector (correct_references).
 */
function normalizeBlocksSpacing(blocks: any[]): any[] {
    // Campos que NO deben normalizarse (URLs, DOIs, identificadores)
    const skipKeys = new Set(['url', 'doi', 'href', 'src', 'id', 'chartSpec', 'commentIds', 'type']);
    function walk(val: unknown, key: string | number | null): unknown {
        if (typeof val === 'string' && !(typeof key === 'string' && skipKeys.has(key))) {
            return normalizeSharedAllSpacing(val);
        }
        if (Array.isArray(val)) return val.map((v, i) => walk(v, i));
        if (val && typeof val === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                out[k] = walk(v, k);
            }
            return out;
        }
        return val;
    }
    return blocks.map((b) => {
        // Excluir bloques Reference: su formato APA7 no debe ser alterado
        // por la heurística de espaciado (B2C, 2(1), DOIs, códigos de artículo).
        if (b?.type === 'Reference') return b;
        return walk(b, null);
    });
}


/**
 * Ajusta índices de ops `modify`, `delete` e `insert` para compensar el drift
 * causado por inserciones/borrados anteriores en la misma respuesta del AI.
 *
 * El AI genera todos los índices relativos al snapshot que vio (pre-ops).
 * Cuando una op `insert` o `delete` desplaza el array, las ops siguientes
 * que usan índices fijos apuntarán a los bloques equivocados.
 *
 * Solo aplica cuando el AI declara `ops_are_sequential: true` en su JSON,
 * indicando que los índices son del snapshot original y deben corregirse.
 *
 * Las ops `replace_text` y `patch_text` son content-addressed (no usan índice)
 * y no necesitan reindexación.
 */
export function reindexOps(ops: any[]): any[] {
    let offset = 0;
    // Track applied moves so we can compute their effect on subsequent op indices.
    // Each move transforms indices non-uniformly: the block at `from` moves to `to`,
    // and blocks between `from` and `to` shift by ±1 depending on direction.
    const appliedMoves: Array<{ from: number; to: number }> = [];

    const transformIndex = (idx: number): number => {
        let result = idx;
        for (const m of appliedMoves) {
            if (result === m.from) {
                result = m.to;
            } else if (m.from < m.to) {
                // move right: blocks in (from, to] shift left by 1
                if (result > m.from && result <= m.to) result -= 1;
            } else if (m.from > m.to) {
                // move left: blocks in [to, from) shift right by 1
                if (result >= m.to && result < m.from) result += 1;
            }
        }
        return result;
    };

    return ops.map(op => {
        if (op.op === 'insert' && typeof op.after === 'number') {
            const adjusted = { ...op, after: transformIndex(op.after + offset) };
            offset += 1;
            return adjusted;
        }
        if (op.op === 'delete' && typeof op.index === 'number') {
            const adjusted = { ...op, index: transformIndex(op.index + offset) };
            offset -= 1;
            return adjusted;
        }
        if (op.op === 'modify' && typeof op.index === 'number') {
            return { ...op, index: transformIndex(op.index + offset) };
        }
        if (op.op === 'move' && typeof op.from === 'number' && typeof op.to === 'number') {
            const adjustedFrom = transformIndex(op.from + offset);
            const adjustedTo = transformIndex(op.to + offset);
            appliedMoves.push({ from: adjustedFrom, to: adjustedTo });
            return { ...op, from: adjustedFrom, to: adjustedTo };
        }
        return op;
    });
}

function findBibliographyStartIndex(blocks: any[]): number {
    const firstReferenceIndex = blocks.findIndex(block => block?.type === 'Reference');
    if (firstReferenceIndex === -1) return -1;

    for (let i = firstReferenceIndex - 1; i >= 0; i--) {
        const block = blocks[i];
        const text = String(block?.text ?? '').trim();
        if (block?.type === 'Paragraph' && text.length === 0) continue;
        if (['Heading1', 'Heading2', 'Heading3'].includes(String(block?.type ?? ''))) return i;
        break;
    }

    return firstReferenceIndex;
}

function referenceBlockHasLocator(block: any): boolean {
    if (!block || block.type !== 'Reference') return true;
    const text = extractBlockTextForSearch(block);
    return /https?:\/\/\S+/i.test(text)
        || /\bdoi:\s*10\.\d{4,9}\/\S+/i.test(text)
        || /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i.test(text);
}

function normalizeReferenceLocator(value: string): string {
    return value
        .trim()
        .replace(/\s+/g, '')
        .replace(/[).,;:]+$/g, '')
        .toLowerCase();
}

function getReferenceDuplicateKeys(block: any): string[] {
    if (!block || block.type !== 'Reference') return [];
    const text = extractBlockTextForSearch(block);
    const keys = new Set<string>();

    for (const match of text.matchAll(/https?:\/\/\S+/gi)) {
        const url = normalizeReferenceLocator(match[0]);
        if (!url) continue;
        keys.add(`url:${url}`);
        const doiFromUrl = url.match(/doi\.org\/(10\.\d{4,9}\/.+)$/i)?.[1];
        if (doiFromUrl) keys.add(`doi:${normalizeReferenceLocator(doiFromUrl)}`);
    }

    for (const match of text.matchAll(/\b(?:doi:\s*)?(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/gi)) {
        keys.add(`doi:${normalizeReferenceLocator(match[1])}`);
    }

    const bibliographicKey = getReferenceSortKey(block);
    if (bibliographicKey.trim()) keys.add(`bib:${bibliographicKey}`);

    return [...keys];
}

function isDuplicateReferenceInsert(blocks: any[], block: any): boolean {
    if (!block || block.type !== 'Reference') return false;
    const nextKeys = getReferenceDuplicateKeys(block);
    if (nextKeys.length === 0) return false;
    const existingKeys = new Set(
        blocks
            .filter(existing => existing?.type === 'Reference')
            .flatMap(getReferenceDuplicateKeys),
    );
    return nextKeys.some(key => existingKeys.has(key));
}

function wouldRemoveReferenceLocator(originalBlock: any, nextBlock: any): boolean {
    return originalBlock?.type === 'Reference'
        && referenceBlockHasLocator(originalBlock)
        && !referenceBlockHasLocator(nextBlock);
}

function getReferenceSortKey(block: any): string {
    const text = extractBlockTextForSearch(block)
        .replace(/\*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
    const author = normalized.match(/^(.+?)\s*\(([^)]+)\)/)?.[1]?.trim() ?? normalized;
    const year = normalized.match(/\(([^)]+)\)/)?.[1]?.trim() ?? '';
    const title = normalized.replace(/^.+?\([^)]+\)\.?\s*/, '').trim();
    return `${author}\u0000${year}\u0000${title}`;
}

function headingLevel(block: any): number | null {
    const match = String(block?.type ?? '').match(/^Heading([1-6])$/);
    return match ? Number(match[1]) : null;
}

function findSectionByHeading(blocks: any[], heading: unknown): { start: number; end: number; level: number } | null {
    if (typeof heading !== 'string' || !heading.trim()) return null;
    const wanted = normalizeTextForMatching(heading);
    const start = blocks.findIndex(block => {
        const level = headingLevel(block);
        return level !== null && normalizeTextForMatching(String(block?.text ?? '')) === wanted;
    });
    if (start === -1) return null;
    const level = headingLevel(blocks[start]) ?? 1;
    let end = blocks.length - 1;
    for (let i = start + 1; i < blocks.length; i++) {
        const currentLevel = headingLevel(blocks[i]);
        if (currentLevel !== null && currentLevel <= level) {
            end = i - 1;
            break;
        }
    }
    return { start, end, level };
}

function findHeadingIndex(blocks: any[], heading: unknown): number {
    if (typeof heading !== 'string' || !heading.trim()) return -1;
    const wanted = normalizeTextForMatching(heading);
    return blocks.findIndex(block => headingLevel(block) !== null && normalizeTextForMatching(String(block?.text ?? '')) === wanted);
}

function firstReferenceBoundary(blocks: any[]): number {
    const bibliographyStart = findBibliographyStartIndex(blocks);
    return bibliographyStart === -1 ? blocks.length : bibliographyStart;
}

export type ApplyOpStatus = 'applied' | 'skipped' | 'failed';
export type ApplyOpResult = {
    op: string;
    status: ApplyOpStatus;
    message: string;
    affectedBlocks: number[];
};

export function formatApplyOpResults(results?: ApplyOpResult[], max = 8): string {
    if (!Array.isArray(results) || results.length === 0) return '';
    const visible = results.slice(0, max).map((result, index) => {
        const affected = Array.isArray(result.affectedBlocks) && result.affectedBlocks.length > 0
            ? ` bloques:[${result.affectedBlocks.slice(0, 8).join(',')}${result.affectedBlocks.length > 8 ? ',...' : ''}]`
            : '';
        return `${index + 1}. ${result.op}: ${result.status}${affected} - ${result.message}`;
    });
    const remaining = results.length > max ? `\n... ${results.length - max} resultado(s) mas.` : '';
    return `\n\nRESULTADO ESTRUCTURADO DE OPS:\n${visible.join('\n')}${remaining}`;
}

function summarizeApplyOpResults(results?: ApplyOpResult[]): string {
    if (!Array.isArray(results) || results.length === 0) return '';
    const counts = results.reduce<Record<ApplyOpStatus, number>>((acc, result) => {
        acc[result.status] = (acc[result.status] ?? 0) + 1;
        return acc;
    }, { applied: 0, skipped: 0, failed: 0 });
    return [
        counts.applied ? `${counts.applied} aplicadas` : '',
        counts.skipped ? `${counts.skipped} omitidas` : '',
        counts.failed ? `${counts.failed} fallidas` : '',
    ].filter(Boolean).join(', ');
}

export function applyOps(originalBlocks: any[], ops: any[], opsAreSequential?: boolean): { blocks: any[]; warnings: string[]; appliedCount: number; results: ApplyOpResult[] } {
    const result = [...originalBlocks];
    const warnings: string[] = [];
    const opResults: ApplyOpResult[] = [];
    let appliedCount = 0;
    let nonReferenceInsertCursor: number | null = null;
    const rawOps = ops.map(op => {
        // Adaptador para edit_document: convierte la sintaxis simplificada {type, oldText, newText}
        // a patch_text (cirurgia in-place) para NO alterar el tipo del bloque destino.
        // IMPORTANTE: NO usar replace_text con type:'Reference' hardcodeado (bug anterior).
        if (op && op.type === 'replace_text' && !op.op) {
            return {
                op: 'patch_text',
                search: op.oldText,
                replace: op.newText,
            };
        }
        return op;
    }).filter(op => op && typeof op.op === 'string');
    // Por defecto los LLMs calculan indices contra el snapshot original que vieron.
    // Reindexar evita que deletes/inserts previos desplacen las operaciones siguientes.
    const valid = opsAreSequential === false ? rawOps : reindexOps(rawOps);
    const record = (op: any, status: ApplyOpStatus, message: string, affectedBlocks: number[] = []) => {
        opResults.push({
            op: typeof op?.op === 'string' ? op.op : 'unknown',
            status,
            message,
            affectedBlocks,
        });
    };
    const warnAndRecord = (op: any, message: string, affectedBlocks: number[] = []) => {
        warnings.push(message);
        warn('applyOps', message);
        record(op, 'skipped', message, affectedBlocks);
    };

    // Auto-promote: convierte cada patch_text/patch_text_all que solo corrige espaciado
    // decimal (coma+espacio) a normalize_decimal_commas, que usa regex estructural y no
    // necesita search exacto. Esto evita que el LLM falle al fabricar frases de memoria.
    for (let i = 0; i < valid.length; i++) {
        const op = valid[i];
        if (op.op === 'normalize_decimal_commas') continue;
        if ((op.op === 'patch_text' || op.op === 'patch_text_all') && isDecimalCommaSpacingPatch(op.search, op.replace)) {
            valid[i] = {
                op: 'normalize_decimal_commas',
                indices: typeof op.index === 'number' && op.index >= 0 ? [op.index] : undefined,
                type: op.type,
                required: true,
            };
        }
    }

    for (const op of valid) {
        if (op.op === 'sort_references') {
            const referenceIndices = result
                .map((block, index) => block?.type === 'Reference' ? index : -1)
                .filter(index => index >= 0);
            if (referenceIndices.length < 2) {
                record(op, 'skipped', 'No hay suficientes bloques Reference para ordenar.', referenceIndices);
                warnings.push('Op sort_references: no hay suficientes bloques Reference para ordenar. Op omitida.');
                continue;
            }
            const sortedReferences = referenceIndices
                .map((index, originalOrder) => ({ block: result[index], originalOrder }))
                .sort((a, b) => {
                    const cmp = getReferenceSortKey(a.block).localeCompare(getReferenceSortKey(b.block), 'es', { sensitivity: 'base' });
                    return cmp !== 0 ? cmp : a.originalOrder - b.originalOrder;
                })
                .map(item => item.block);
            const changed = referenceIndices.some((index, position) => result[index] !== sortedReferences[position]);
            if (!changed) {
                record(op, 'skipped', 'Las referencias ya estaban en orden alfabetico.', referenceIndices);
                warnings.push('Op sort_references: las referencias ya estaban en orden alfabetico. Op omitida.');
                continue;
            }
            referenceIndices.forEach((index, position) => {
                result[index] = sortedReferences[position];
            });
            appliedCount++;
            record(op, 'applied', `Referencias ordenadas alfabeticamente (${referenceIndices.length}).`, referenceIndices);
        } else if (op.op === 'delete_section') {
            const section = findSectionByHeading(result, op.heading);
            if (!section) {
                const w = `Op delete_section: no se encontró heading "${String(op.heading ?? '').slice(0, 80)}". Op omitida.`;
                warnAndRecord(op, w);
                continue;
            }
            const affected = Array.from({ length: section.end - section.start + 1 }, (_, idx) => section.start + idx);
            result.splice(section.start, section.end - section.start + 1);
            appliedCount++;
            record(op, 'applied', `Seccion "${String(op.heading)}" eliminada.`, affected);
        } else if (op.op === 'move_section') {
            const section = findSectionByHeading(result, op.heading);
            if (!section) {
                const w = `Op move_section: no se encontró heading origen "${String(op.heading ?? '').slice(0, 80)}". Op omitida.`;
                warnAndRecord(op, w);
                continue;
            }
            const affected = Array.from({ length: section.end - section.start + 1 }, (_, idx) => section.start + idx);
            const moved = result.splice(section.start, section.end - section.start + 1);
            const rawTarget = typeof op.before_heading === 'string'
                ? findHeadingIndex(result, op.before_heading)
                : typeof op.after_heading === 'string'
                    ? findSectionByHeading(result, op.after_heading)?.end ?? -1
                    : -1;
            if (rawTarget === -1) {
                result.splice(section.start, 0, ...moved);
                const target = String(op.before_heading ?? op.after_heading ?? '').slice(0, 80);
                const w = `Op move_section: no se encontró heading destino "${target}". Op omitida.`;
                warnAndRecord(op, w, affected);
                continue;
            }
            let insertAt = typeof op.before_heading === 'string' ? rawTarget : rawTarget + 1;
            insertAt = Math.min(insertAt, firstReferenceBoundary(result));
            result.splice(insertAt, 0, ...moved);
            appliedCount++;
            record(op, 'applied', `Seccion "${String(op.heading)}" movida.`, affected);
        } else if ((op.op === 'insert_before_section' || op.op === 'insert_after_section') && Array.isArray(op.blocks)) {
            const target = findSectionByHeading(result, op.heading);
            if (!target) {
                const w = `Op ${op.op}: no se encontró heading "${String(op.heading ?? '').slice(0, 80)}". Op omitida.`;
                warnAndRecord(op, w);
                continue;
            }
            const blocksToInsert = op.blocks.filter((block: any) => block && typeof block.type === 'string');
            if (blocksToInsert.length === 0) {
                const w = `Op ${op.op}: no se recibieron bloques válidos para insertar. Op omitida.`;
                warnAndRecord(op, w);
                continue;
            }
            let insertAt = op.op === 'insert_before_section' ? target.start : target.end + 1;
            if (blocksToInsert.some((block: any) => block.type !== 'Reference')) {
                insertAt = Math.min(insertAt, firstReferenceBoundary(result));
            }
            result.splice(insertAt, 0, ...blocksToInsert);
            appliedCount++;
            record(op, 'applied', `${blocksToInsert.length} bloque(s) insertado(s) ${op.op === 'insert_before_section' ? 'antes' : 'despues'} de "${String(op.heading)}".`, Array.from({ length: blocksToInsert.length }, (_, idx) => insertAt + idx));
        } else if (op.op === 'normalize_decimal_commas') {
            const targets = Array.isArray(op.indices)
                ? new Set(op.indices.filter((idx: unknown): idx is number => typeof idx === 'number'))
                : null;
            const expectedType = typeof op.type === 'string' ? op.type : undefined;
            let changed = 0;
            for (let i = 0; i < result.length; i++) {
                if (targets && !targets.has(i)) continue;
                if (expectedType && result[i]?.type !== expectedType) continue;
                const patched = normalizeDocumentSpacingBlocks([result[i]]).blocks[0];
                if (JSON.stringify(patched) !== JSON.stringify(result[i])) {
                    result[i] = patched;
                    changed++;
                    appliedCount++;
                }
            }
            if (changed === 0 && op.required === true) {
                // Si los bloques ya estaban normalizados, contar como aplicada (la intención era correcta)
                const scopeBlocks = targets && targets.size > 0
                    ? result.filter((_, idx) => targets.has(idx))
                    : (expectedType ? result.filter(b => b?.type === expectedType) : result);
                if (scopeBlocks.length > 0 && normalizeDocumentSpacingBlocks(scopeBlocks).changedCount === 0) {
                    appliedCount++;
                } else {
                    const scope = targets ? ` en bloques ${Array.from(targets).join(', ')}` : '';
                    const w = `Op normalize_decimal_commas: no encontró espacios tras coma decimal${scope}. Op sin cambios.`;
                    warnings.push(w);
                    warn('applyOps', w);
                }
            }
        } else if (op.op === 'modify' && typeof op.index === 'number' && op.block) {
            if (op.index >= 0 && op.index < result.length) {
                // Guard opcional: si expect_type no coincide, saltar la op
                if (op.expect_type && result[op.index]?.type !== op.expect_type) {
                    const actualText = typeof result[op.index]?.text === 'string'
                        ? result[op.index].text.slice(0, 100) : '(sin texto)';
                    const w = `Op modify[${op.index}]: bloque es tipo "${result[op.index]?.type}", esperado "${op.expect_type}". Op omitida. Texto real del bloque: "${actualText}". Si necesitas editar este bloque, usa el tipo correcto o elimina expect_type.`;
                    warnings.push(w);
                    warn('applyOps', w);
                } else {
                    const original = result[op.index];
                    // Guard: evitar reemplazo destructivo de contenido textual
                    const origText = typeof original?.text === 'string' ? original.text : '';
                    const newText = typeof op.block?.text === 'string' ? op.block.text : '';
                    if (wouldRemoveReferenceLocator(original, op.block)) {
                        const w = `Op modify[${op.index}]: bloque Reference rechazado porque eliminaría la URL o DOI verificable existente.`;
                        warnings.push(w);
                        warn('applyOps', w);
                    } else if (origText.length > 100 && newText.length < origText.length * 0.15 && newText.length < 60) {
                        const w = `Op modify[${op.index}]: rechazada por riesgo de pérdida de contenido (original ${origText.length} chars → nuevo ${newText.length} chars).`;
                        warnings.push(w);
                        warn('applyOps', w);
                    } else {
                        result[op.index] = {
                            ...original,
                            ...op.block,
                            commentIds: op.block.commentIds ?? original?.commentIds,
                        };
                        appliedCount++;
                    }
                }
            }
        } else if (op.op === 'replace_text' && typeof op.search === 'string' && op.block) {
            // Encuentra el primer bloque cuyo contenido contiene la frase buscada
            // Multi-tier fallback: exact → whitespace → anchor → keyword → fuzzy
            const searchLower = normalizeUnicode(op.search).toLowerCase();
            const searchLen = (op.search ?? '').length;
            const normalizeWS = (s: string) => normalizeUnicode(s).replace(/\s+/g, ' ').trim().toLowerCase();

            // Normalización de citas para mejor matching
            const normalizeCitations = (text: string) => {
                return text
                    .replace(/\(([A-Z]+)\s*\[\1\]/g, '($1')  // (DANE [DANE] → (DANE
                    .replace(/,\s*20(\d{2})\)/g, ', 20$1)')  // Fix spacing in years
                    .replace(/(\d+)%/g, '$1 %')  // Fix spacing in percentages
                    .replace(/(\d+)\s*billones/g, '$1 billones');  // Fix number spacing
            };
            const normalizedSearchWithCitations = normalizeCitations(searchLower);

            // Tier 1: exact substring
            let targetIdx = result.findIndex((b: any) =>
                extractBlockTextForSearch(b).toLowerCase().includes(searchLower) ||
                extractBlockTextForSearch(b).toLowerCase().includes(normalizedSearchWithCitations)
            );
            // Tier 2: normalized whitespace (colapsa múltiples espacios/saltos de línea)
            if (targetIdx === -1) {
                const normalizedSearch = normalizeWS(op.search);
                const normalizedSearchCitations = normalizeCitations(normalizedSearch);
                targetIdx = result.findIndex((b: any) =>
                    normalizeWS(extractBlockTextForSearch(b)).includes(normalizedSearch) ||
                    normalizeWS(extractBlockTextForSearch(b)).includes(normalizedSearchCitations)
                );
            }
            // Tier 3: anchor match — primeros 60 + últimos 60 chars (para bloques largos)
            if (targetIdx === -1 && op.search.length > 60) {
                const anchor = searchLower.slice(0, 60);
                const tail = searchLower.slice(-60);
                const anchorNormalized = normalizeCitations(anchor);
                const tailNormalized = normalizeCitations(tail);
                targetIdx = result.findIndex((b: any) => {
                    const t = extractBlockTextForSearch(b).toLowerCase();
                    return (t.includes(anchor) && t.includes(tail)) ||
                           (t.includes(anchorNormalized) && t.includes(tailNormalized));
                });
            }
            // Tier 4: keyword fallback — si el search fue fabricado de memoria,
            // buscar el bloque que contenga las 3+ palabras clave mas largas
            if (targetIdx === -1) {
                const keyWords = searchLower.split(/\s+/).filter((w: string) => w.length > 5).slice(0, 5);
                if (keyWords.length >= 3) {
                    targetIdx = result.findIndex((b: any) => {
                        const t = extractBlockTextForSearch(b).toLowerCase();
                        return keyWords.every((kw: string) => t.includes(kw));
                    });
                }
            }
            // Tier 5: normalización agresiva sin whitespace — resuelve "septiembre17" vs "septiembre 17"
            if (targetIdx === -1 && searchLower.length >= 20) {
                const stripWS = (s: string) => s.replace(/\s+/g, '').toLowerCase();
                const searchStripped = stripWS(normalizeUnicode(op.search));
                if (searchStripped.length >= 20) {
                    targetIdx = result.findIndex((b: any) => {
                        const t = normalizeUnicode(extractBlockTextForSearch(b));
                        return stripWS(t).includes(searchStripped);
                    });
                }
            }
            // Tier 6: normalizar espaciado del LLM (agrega espacios faltantes entre letras/dígitos,
            // después de comas, etc.) y buscar en el texto original con whitespace normalizado.
            if (targetIdx === -1 && op.search.length >= 20) {
                const spacedSearch = normalizeSpacing(normalizeUnicode(op.search));
                const spacedNorm = normalizeWS(spacedSearch).toLowerCase();
                if (spacedNorm.length >= 20 && spacedNorm !== normalizeWS(normalizeUnicode(op.search)).toLowerCase()) {
                    targetIdx = result.findIndex((b: any) => {
                        const t = extractBlockTextForSearch(b).toLowerCase();
                        return normalizeWS(t).includes(spacedNorm);
                    });
                }
            }

            if (targetIdx !== -1) {
                const original = result[targetIdx];
                const origTypeReplace = original?.type;
                const origTextReplace = typeof original?.text === 'string' ? original.text : '';
                const newTextReplace = typeof op.block?.text === 'string' ? op.block.text : '';
                // Guard: evitar reemplazo destructivo de contenido textual (opuesto: largo → corto)
                if (wouldRemoveReferenceLocator(original, op.block)) {
                    const w = `Op replace_text[${targetIdx}]: bloque Reference rechazado porque eliminaría la URL o DOI verificable existente.`;
                    warnings.push(w);
                    warn('applyOps', w);
                } else if (origTextReplace.length > 100 && newTextReplace.length < origTextReplace.length * 0.15 && newTextReplace.length < 60) {
                    const w = `Op replace_text[${targetIdx}]: rechazada por riesgo de pérdida de contenido (original ${origTextReplace.length} chars → nuevo ${newTextReplace.length} chars).`;
                    warnings.push(w);
                    warn('applyOps', w);
                // Guard: evitar reemplazo masivo (search corto → newText enorme) — abuso de edit_document para añadir secciones
                } else if (searchLen < 200 && newTextReplace.length > 800 && newTextReplace.length > searchLen * 5) {
                    const w = `Op replace_text[${targetIdx}]: rechazada por expansión masiva (search ${searchLen} chars → newText ${newTextReplace.length} chars). Para añadir secciones nuevas usa el editor principal con op "insert", no edit_document.`;
                    warnings.push(w);
                    warn('applyOps', w);
                // Guard: edit_document está diseñado para corregir referencias. Si el bloque destino
                // no es Reference y el texto nuevo es grande, verificar que sea una edición legítima
                // (búsqueda sustancial + cambio proporcionado) y no una inserción masiva disfrazada.
                } else if (origTypeReplace && origTypeReplace !== 'Reference' && newTextReplace.length > 500) {
                    const sizeRatio = newTextReplace.length / Math.max(origTextReplace.length, 1);
                    const isSubstantialSearch = searchLen >= 100;
                    const isProportionalChange = sizeRatio >= 0.4 && sizeRatio <= 2.5;
                    if (isSubstantialSearch && isProportionalChange) {
                        // Edición legítima: búsqueda sustancial con cambio de tamaño proporcionado.
                        // Ej: corregir citas APA en un párrafo largo manteniendo el contenido.
                        result[targetIdx] = {
                            ...original,
                            ...op.block,
                            commentIds: op.block.commentIds ?? original?.commentIds,
                        };
                        appliedCount++;
                    } else {
                        const w = `Op replace_text[${targetIdx}]: bloque destino es tipo "${origTypeReplace}" (no Reference) con cambio desproporcionado (search ${searchLen} chars, ratio ${sizeRatio.toFixed(2)}x). Para modificaciones grandes en este tipo de bloque usa "modify" o "insert".`;
                        warnings.push(w);
                        warn('applyOps', w);
                    }
                } else {
                    result[targetIdx] = {
                        ...original,
                        ...op.block,
                        commentIds: op.block.commentIds ?? original?.commentIds,
                    };
                    appliedCount++;
                }
            } else {
                const actualTexts = result.map((b: any, i: number) =>
                    `[${i}] ${extractBlockTextForSearch(b).slice(0, 100)}`
                ).join('\n');
                const w = `Op replace_text: búsqueda "${op.search.slice(0, 60)}..." no encontrada. Textos disponibles:\n${actualTexts.slice(0, 500)}. Op omitida.`;
                warnings.push(w);
                warn('applyOps', w);
            }
        } else if (op.op === 'patch_text_all' && typeof op.search === 'string' && typeof op.replace === 'string') {
            if ((op.search as string).trim().length < 3) {
                const w = `Op patch_text_all: search muy corto (${(op.search as string).trim().length} chars, minimo 3). Riesgo de corrupcion. Op omitida.`;
                warnings.push(w);
                warn('applyOps', w);
                continue;
            }
            const expectedType = typeof op.type === 'string' ? op.type : undefined;
            let changed = 0;
            const applyPatch = (val: unknown): unknown => {
                if (typeof val === 'string') {
                    const normalizedVal = normalizeUnicode(val);
                    const normalizedSearch = normalizeUnicode(op.search);
                    if (normalizedVal.includes(normalizedSearch)) {
                        // Case-insensitive replace preserving original casing
                        const idx = normalizedVal.indexOf(normalizedSearch);
                        return val.slice(0, idx) + op.replace + val.slice(idx + op.search.length);
                    }

                    // Fallback: búsqueda insensible a mayúsculas/minúsculas y flexible con espacios
                    try {
                        const escaped = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
                        const re = new RegExp(escaped, 'gi');
                        if (re.test(normalizedVal)) return normalizedVal.replace(re, op.replace);
                    } catch { /* ignorar regex inválido */ }

                    // Fallback 2: normalizar espaciado (agregar espacios faltantes entre letras/dígitos,
                    // después de comas, etc.) — resuelve "para2026" vs "para 2026"
                    const decimalCommaRe = buildDecimalCommaFlexibleRegex(op.search);
                    if (decimalCommaRe?.test(normalizedVal)) {
                        return normalizedVal.replace(decimalCommaRe, op.replace);
                    }

                    const spacedSearch = normalizeSpacing(normalizedSearch);
                    if (spacedSearch !== normalizedSearch) {
                        if (normalizedVal.includes(spacedSearch)) {
                            const idx = normalizedVal.indexOf(spacedSearch);
                            return val.slice(0, idx) + op.replace + val.slice(idx + spacedSearch.length);
                        }
                        try {
                            const escaped = spacedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
                            const re = new RegExp(escaped, 'gi');
                            if (re.test(normalizedVal)) return normalizedVal.replace(re, op.replace);
                        } catch { /* ignorar regex inválido */ }
                    }

                    return val;
                }
                if (Array.isArray(val)) return val.map(applyPatch);
                if (val && typeof val === 'object') {
                    const out: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = applyPatch(v);
                    return out;
                }
                return val;
            };

            for (let i = 0; i < result.length; i++) {
                const blk = result[i];
                if (!expectedType && blk?.type === 'Reference') continue;
                
                // Compatibilidad de tipos flexible para encabezados (incluye 'Header' como sinónimo frecuente de la IA)
                const isHeading = (t: string) => t && (t.startsWith('Heading') || t.startsWith('Header') || t === 'Title' || t === 'Subtitle');
                const typesMatch = expectedType === blk?.type || (isHeading(expectedType || '') && isHeading(blk?.type || ''));

                if (expectedType && !typesMatch) continue;
                const patched = applyPatch(blk) as typeof blk;
                if (JSON.stringify(patched) !== JSON.stringify(blk)) {
                    if (wouldRemoveReferenceLocator(blk, patched)) {
                        const w = `Op patch_text_all[${i}]: bloque Reference rechazado porque eliminaría la URL o DOI verificable existente.`;
                        warnings.push(w);
                        warn('applyOps', w);
                        continue;
                    }
                    result[i] = patched;
                    changed++;
                    appliedCount++;
                }
            }
            if (changed === 0) {
                const scopedBlocks = expectedType ? result.filter((b: any) => b?.type === expectedType) : result;
                const alreadyDecimalNormalized = normalizeDocumentSpacingBlocks(scopedBlocks).changedCount === 0;
                if (isDecimalCommaSpacingPatch(op.search, op.replace) && alreadyDecimalNormalized) {
                    appliedCount++;
                    continue;
                }
                const scope = expectedType ? ` en bloques ${expectedType}` : '';
                const w = `Op patch_text_all: frase "${op.search.slice(0, 60)}" no encontrada${scope}. Op omitida.`;
                warnings.push(w);
                warn('applyOps', w);
            }
        } else if (op.op === 'patch_text' && typeof op.search === 'string' && typeof op.replace === 'string') {
            // Cirugía sub-bloque: reemplaza una frase dentro de block.text sin reescribir todo el bloque
            // Inspirado en OpenClaw seekSequence para ediciones quirúrgicas internas
            const ptSearch = op.search;
            const ptReplace = op.replace;
            // Safety: rechazar searchs demasiado cortos que pueden hacer match parcial y corromper texto
            if (ptSearch.trim().length < 3) {
                const w = `Op patch_text: search muy corto (${ptSearch.trim().length} chars, minimo 3). Riesgo de corrupcion de texto. Usa replace_text con el bloque completo o un search mas largo. Op omitida.`;
                warnings.push(w);
                warn('applyOps', w);
                continue;
            }
            let ptIdx = typeof op.index === 'number' ? op.index : -1;
            // Si no se provee index, buscarlo por contenido (misma lógica multi-tier de replace_text)
            if (ptIdx === -1 || ptIdx >= result.length) {
                const searchLow = normalizeUnicode(ptSearch).toLowerCase();
                const normalizeWS = (s: string) => normalizeUnicode(s).replace(/\s+/g, ' ').trim().toLowerCase();
                // Tier 1: exact substring
                ptIdx = result.findIndex((b: any) => extractBlockTextForSearch(b).toLowerCase().includes(searchLow));
                // Tier 2: normalized whitespace
                if (ptIdx === -1) {
                    ptIdx = result.findIndex((b: any) => normalizeWS(extractBlockTextForSearch(b)).includes(normalizeWS(ptSearch)));
                }
                // Tier 3: anchor match (primeros 60 + últimos 60 chars)
                if (ptIdx === -1 && ptSearch.length > 60) {
                    const anchor = searchLow.slice(0, 60);
                    const tail = searchLow.slice(-60);
                    ptIdx = result.findIndex((b: any) => {
                        const t = extractBlockTextForSearch(b).toLowerCase();
                        return (t.includes(anchor) && t.includes(tail));
                    });
                }
                // Tier 4: búsqueda por palabras clave (3+ palabras más largas del search)
                if (ptIdx === -1) {
                    const keyWords = searchLow.split(/\s+/).filter((w: string) => w.length > 5).slice(0, 5);
                    if (keyWords.length >= 3) {
                        ptIdx = result.findIndex((b: any) => {
                            const t = extractBlockTextForSearch(b).toLowerCase();
                            return keyWords.every((kw: string) => t.includes(kw));
                        });
                    }
                }
                // Tier 5: normalización agresiva sin whitespace — resuelve "septiembre17" vs "septiembre 17"
                if (ptIdx === -1 && ptSearch.length >= 20) {
                    const stripWS = (s: string) => s.replace(/\s+/g, '').toLowerCase();
                    const searchStripped = stripWS(normalizeUnicode(ptSearch));
                    if (searchStripped.length >= 20) {
                        ptIdx = result.findIndex((b: any) => {
                            const t = normalizeUnicode(extractBlockTextForSearch(b));
                            return stripWS(t).includes(searchStripped);
                        });
                    }
                }
                // Tier 6: normalizar espaciado del LLM (agrega espacios faltantes entre letras/dígitos,
                // después de comas, etc.) y buscar en el texto original con whitespace normalizado.
                // Resuelve "para2026" vs "para 2026", ",2024" vs ", 2024", "en9" vs "en 9".
                if (ptIdx === -1 && ptSearch.length >= 20) {
                    const spacedSearch = normalizeSpacing(normalizeUnicode(ptSearch));
                    const normalizeWS = (s: string) => normalizeUnicode(s).replace(/\s+/g, ' ').trim().toLowerCase();
                    const spacedNorm = normalizeWS(spacedSearch);
                    if (spacedNorm.length >= 20 && spacedNorm !== normalizeWS(normalizeUnicode(ptSearch))) {
                        ptIdx = result.findIndex((b: any) => {
                            const t = normalizeUnicode(extractBlockTextForSearch(b));
                            return normalizeWS(t).includes(spacedNorm);
                        });
                    }
                }
            }
            if (ptIdx !== -1 && ptIdx < result.length) {
                const blk = result[ptIdx];
                const ptSearchLower = normalizeUnicode(ptSearch).toLowerCase();
                const normalizeWS = (s: string) => normalizeUnicode(s).replace(/\s+/g, ' ').trim().toLowerCase();
                const ptSearchNorm = normalizeWS(ptSearch);

                const applyPatch = (val: unknown): unknown => {
                    if (typeof val === 'string') {
                        // Intentar match exacto primero (normalizado para manejar comillas curvas, guiones, etc.)
                        const valNorm = normalizeUnicode(val);
                        const searchNorm = normalizeUnicode(ptSearch);
                        if (valNorm.includes(searchNorm)) {
                            const idx = valNorm.indexOf(searchNorm);
                            return val.slice(0, idx) + ptReplace + val.slice(idx + ptSearch.length);
                        }

                        // Si falla, intentar match case-insensitive si la frase es única
                        const valLower = valNorm.toLowerCase();
                        if (valLower.includes(ptSearchLower)) {
                            const startIdx = valLower.indexOf(ptSearchLower);
                            if (startIdx !== -1 && valLower.indexOf(ptSearchLower, startIdx + 1) === -1) {
                                return val.slice(0, startIdx) + ptReplace + val.slice(startIdx + ptSearch.length);
                            }
                        }

                        // Si falla, intentar match con normalización de espacios (común en APA s.f. vs s. f.)
                        const valWSNorm = normalizeWS(val);
                        if (valWSNorm.includes(ptSearchNorm)) {
                            const escapedSearch = normalizeUnicode(ptSearch).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
                            try {
                                const rx = new RegExp(escapedSearch, 'gi');
                                return val.replace(rx, ptReplace);
                            } catch {
                                return val;
                            }
                        }

                        // Fallback: normalizar espaciado (agregar espacios faltantes entre letras/dígitos,
                        // después de comas, paréntesis, etc.) y buscar en el texto normalizado del bloque.
                        const decimalCommaRe = buildDecimalCommaFlexibleRegex(ptSearch);
                        if (decimalCommaRe?.test(valNorm)) {
                            return valNorm.replace(decimalCommaRe, ptReplace);
                        }

                        const spacedSearch = normalizeSpacing(normalizeUnicode(ptSearch));
                        const valWS = normalizeWS(val);
                        const spacedNorm = normalizeWS(spacedSearch);
                        if (spacedNorm !== ptSearchNorm && valWS.includes(spacedNorm)) {
                            try {
                                const escaped = spacedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
                                const rx = new RegExp(escaped, 'gi');
                                const replaced = val.replace(rx, ptReplace);
                                if (replaced !== val) return replaced;
                            } catch { /* ignorar regex inválido */ }
                        }

                        // Tier 4: normalización agresiva — eliminar TODOS los whitespace y comparar.
                        // Resuelve "septiembre17" vs "septiembre 17", ",2024" vs ", 2024", etc.
                        const stripWS = (s: string) => normalizeUnicode(s).replace(/\s+/g, '').toLowerCase();
                        const valStripped = stripWS(val);
                        const searchStripped = stripWS(ptSearch);
                        if (searchStripped.length >= 20 && valStripped.includes(searchStripped)) {
                            const escaped = normalizeUnicode(ptSearch)
                                .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                            // Insertar \s* entre cada par de caracteres no-espacio consecutivos
                            const flexible = escaped.replace(/(\S)(\S)/g, '$1\\s*$2');
                            try {
                                const rx = new RegExp(flexible, 'gi');
                                const replaced = val.replace(rx, ptReplace);
                                if (replaced !== val) return replaced;
                            } catch {
                                // fallback: regex inválido, continuar
                            }
                        }

                        return val;
                    }
                    if (Array.isArray(val)) return val.map(applyPatch);
                    if (val && typeof val === 'object') {
                        const out: Record<string, unknown> = {};
                        for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = applyPatch(v);
                        return out;
                    }
                    return val;
                };
                const patched = applyPatch(blk) as typeof blk;
                if (JSON.stringify(patched) === JSON.stringify(blk)) {
                    const blockAlreadyDecimalNormalized = normalizeDocumentSpacingBlocks([blk]).changedCount === 0;
                    if (isDecimalCommaSpacingPatch(ptSearch, ptReplace) && blockAlreadyDecimalNormalized) {
                        appliedCount++;
                        continue;
                    }
                    const w = `Op patch_text[${ptIdx}]: frase "${ptSearch.slice(0, 60)}" no encontrada en el bloque. Op omitida.`;
                    warnings.push(w);
                    warn('applyOps', w);
                } else {
                    if (wouldRemoveReferenceLocator(blk, patched)) {
                        const w = `Op patch_text[${ptIdx}]: bloque Reference rechazado porque eliminaría la URL o DOI verificable existente.`;
                        warnings.push(w);
                        warn('applyOps', w);
                        continue;
                    }
                    result[ptIdx] = patched;
                    appliedCount++;
                }
            } else {
                const w = `Op patch_text: no se encontró bloque que contenga "${ptSearch.slice(0, 60)}". Op omitida.`;
                warnings.push(w);
                warn('applyOps', w);
            }
        } else if (op.op === 'delete' && typeof op.index === 'number') {
            if (op.index >= 0 && op.index < result.length) {
                const affected = [op.index];
                result.splice(op.index, 1);
                appliedCount++;
                record(op, 'applied', `Bloque ${op.index} eliminado.`, affected);
            } else {
                const w = `Op delete[${op.index}]: índice fuera de rango. Op omitida.`;
                warnAndRecord(op, w);
            }
        } else if (op.op === 'insert' && op.block) {
            if (op.block.type === 'Reference' && !referenceBlockHasLocator(op.block)) {
                const w = 'Op insert: bloque Reference rechazado porque no contiene URL http(s) ni DOI verificable.';
                warnAndRecord(op, w);
                continue;
            }
            if (op.block.type === 'Reference' && isDuplicateReferenceInsert(result, op.block)) {
                const w = 'Op insert: bloque Reference rechazado porque duplica una referencia existente.';
                warnAndRecord(op, w);
                continue;
            }
            // Interceptación estricta: forzar siempre que las Referencias vayan al final del todo,
            // sin importar el índice que haya calculado la IA, para evitar que queden en medio del texto.
            let insertAt: number;
            const bibliographyStartBeforeInsert = findBibliographyStartIndex(result);
            if (op.block.type === 'Reference' && (typeof op.after !== 'number' || bibliographyStartBeforeInsert !== -1)) {
                insertAt = result.length;
            } else {
                const after = typeof op.after === 'number' ? op.after : result.length - 1;
                insertAt = Math.min(after + 1, result.length);
            }
            if (op.block.type !== 'Reference') {
                const bibliographyStart = bibliographyStartBeforeInsert;
                if (bibliographyStart !== -1 && insertAt >= bibliographyStart) {
                    insertAt = nonReferenceInsertCursor ?? bibliographyStart;
                    nonReferenceInsertCursor = insertAt + 1;
                    info('applyOps Op insert: bloque no-Reference reubicado antes de la bibliografia final para preservar Referencias como ultima seccion.');
                }
            }
            result.splice(Math.max(insertAt, 0), 0, op.block);
            appliedCount++;
            record(op, 'applied', `Bloque insertado en índice ${Math.max(insertAt, 0)}.`, [Math.max(insertAt, 0)]);
        } else if (op.op === 'move' && typeof op.from === 'number' && typeof op.to === 'number') {
            if (op.from >= 0 && op.from < result.length) {
                const [block] = result.splice(op.from, 1);
                let insertIdx = Math.min(Math.max(op.to, 0), result.length);
                const bibliographyStart = findBibliographyStartIndex(result);
                if (bibliographyStart !== -1) {
                    if (block?.type === 'Reference' && insertIdx < bibliographyStart) {
                        insertIdx = result.length;
                        info('applyOps Op move: bloque Reference reubicado dentro de la bibliografia final.');
                    } else if (block?.type !== 'Reference' && insertIdx >= bibliographyStart) {
                        insertIdx = bibliographyStart;
                        info('applyOps Op move: bloque no-Reference reubicado antes de la bibliografia final.');
                    }
                }
                result.splice(insertIdx, 0, block);
                appliedCount++;
                record(op, 'applied', `Bloque movido de ${op.from} a ${insertIdx}.`, [op.from, insertIdx]);
            } else {
                const w = `Op move: índice origen ${op.from} fuera de rango. Op omitida.`;
                warnAndRecord(op, w);
            }
        } else {
            const w = `Op ${String(op.op ?? 'desconocida')}: operación no reconocida o argumentos incompletos. Op omitida.`;
            warnAndRecord(op, w);
        }
    }

    return { blocks: result, warnings, appliedCount, results: opResults };
}

export function isDangerouslyPartialLegacyBlocks(originalBlocks: unknown, candidateBlocks: unknown, replaceDocument?: unknown): boolean {
    if (replaceDocument === true) return false;
    if (!Array.isArray(originalBlocks) || !Array.isArray(candidateBlocks)) return false;
    if (originalBlocks.length < 10) return false;
    return candidateBlocks.length < Math.ceil(originalBlocks.length * 0.7);
}

function countAppliedOpsForDisplay(totalOps: number, changedUnits: number, warnings: string[] | undefined): number {
    if (totalOps <= 0 || changedUnits <= 0) return 0;
    const warningCount = warnings?.length ?? 0;
    if (warningCount > 0) return Math.max(0, Math.min(totalOps, totalOps - warningCount));
    return Math.min(totalOps, changedUnits);
}

/**
 * Extrae el rango de bloques de la sección detectada.
 * Returns null si la sección no existe en el documento (fallback a full).
 */
function extractSection(scope: EditScope, blocks: any[]): SectionInfo | null {
    if (scope === 'full' || !blocks.length) return null;

    if (scope === 'references') {
        // Empieza en el primer bloque Reference o en el heading inmediatamente anterior a referencias.
        const start = blocks.findIndex((b, index) => {
            if (b.type === 'Reference') return true;
            if (!['Heading1', 'Heading2'].includes(b.type)) return false;

            for (let j = index + 1; j < blocks.length; j++) {
                const next = blocks[j];
                const emptyParagraph = next?.type === 'Paragraph' && String(next?.text ?? '').trim().length === 0;
                if (emptyParagraph) continue;
                return next?.type === 'Reference';
            }
            return false;
        });
        if (start === -1) return null;
        return { section: blocks.slice(start), start, end: blocks.length - 1 };
    }

    const headingIdx = blocks.findIndex(b =>
        ['Heading1', 'Heading2', 'Heading3'].includes(b.type)
        && (() => {
            const text = normalizeTextForMatching(String(b.text ?? ''));
            if (scope === 'abstract') return text.includes('abstract') || text.includes('resumen');
            if (scope === 'introduction') return text.includes('introduccion');
            if (scope === 'conclusion') return text.includes('conclusion') || text.includes('conclusiones');
            return false;
        })()
    );
    if (headingIdx === -1) return null;

    // El siguiente heading del mismo nivel o superior marca el fin de la sección
    const headingType = String(blocks[headingIdx].type ?? '');
    const headingLevel = headingType.startsWith('Heading')
        ? Number(headingType.slice('Heading'.length))
        : NaN;
    let end = blocks.length - 1;
    for (let i = headingIdx + 1; i < blocks.length; i++) {
        const currentType = String(blocks[i].type ?? '');
        if (!currentType.startsWith('Heading')) continue;
        const currentLevel = Number(currentType.slice('Heading'.length));
        if (Number.isFinite(currentLevel) && Number.isFinite(headingLevel) && currentLevel <= headingLevel) {
            end = i - 1;
            break;
        }
    }
    return { section: blocks.slice(headingIdx, end + 1), start: headingIdx, end };
}

// ── Herramientas AI (function calling) ────────────────────────────────────────

interface ToolCall {
    name: string;
    args: Record<string, unknown>;
}

type ToolPlannerProvider = 'gemini-api' | 'gemini-cli' | string | undefined;

type ToolDeclaration = {
    name: string;
    description: string;
    parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
    };
};

/** Carga las declaraciones de herramientas base desde config/tools.json */
function loadBaseTools(): ToolDeclaration[] {
    const toolsPath = path.join(process.cwd(), 'src', 'config', 'tools.json');
    if (!fs.existsSync(toolsPath)) return [];
    try {
        const content = fs.readFileSync(toolsPath, 'utf8');
        const currentYear = new Date().getFullYear().toString();
        const withYear = content.replace(/\{\{year\}\}/g, currentYear);
        return JSON.parse(withYear);
    } catch (e) {
        console.error('Error al cargar base tools:', e);
        return [];
    }
}

function getAvailableToolDeclarations(options: {
    provider?: ToolPlannerProvider;
    apiKey?: string;
    codexManagedWebSearchEnabled?: boolean;
    sessionId?: string;
}): ToolDeclaration[] {
    const baseTools = loadBaseTools().filter(tool => {
        if (tool.name === 'web_search' && options.provider === 'openai-codex' && options.codexManagedWebSearchEnabled === false) {
            return false;
        }
        return true;
    });

    // Inyectar Skills dinámicas como herramientas virtuales (Progressive Disclosure)
    const skills = loadSkills();
    const skillTools: ToolDeclaration[] = skills.map(skill => ({
        name: `skill_${skill.metadata.name}`,
        description: skill.metadata.description,
        parameters: {
            type: 'object',
            properties: {}
        }
    }));

    const commentTool: ToolDeclaration = {
        name: 'resolve_comments',
        description: 'Carga el contexto de los comentarios de revisión pendientes del documento para resolverlos. Úsala cuando el usuario pida resolver, solucionar, corregir o atender los comentarios del documento.',
        parameters: { type: 'object', properties: {} },
    };

    const grepSearchTool: ToolDeclaration = {
        name: 'grep_search',
        description: 'Busca contenido en los bloques del documento utilizando una expresión regular (Regex). Es extremadamente rápida y exacta. Devuelve el número de bloque y el contenido que hace match. CUÁNDO NO USAR: No la uses si el texto que buscas puede tener variaciones de formato o acento; en ese caso usa search_document. PREFIERE SOBRE: search_document cuando conoces el patrón exacto (ej: un apellido, un número, una cita). CASOS BORDE: Si no hay resultados, intenta sin diacríticos o con alternativas (ej: "Garc[ií]a" en vez de "García").',
        parameters: {
            type: 'object',
            properties: {
                regex: { type: 'string', description: 'La expresión regular de JavaScript a buscar. REGLA ESTRICTA: Si buscas una fuente puntual que el humano te pidió en el último mensaje, DEBES buscar únicamente esa fuente. ¡TIENES PROHIBIDO concatenar con | nombres de fuentes de turnos pasados del historial! Si lo haces, destruirás la consulta actual.' },
                case_insensitive: { type: 'boolean', description: 'Ignorar mayúsculas y minúsculas (flag i). Por defecto es true.' },
                type: { type: 'string', description: 'Restringir la búsqueda a un tipo de bloque específico (ej: "Reference", "Paragraph"). Opcional.' }
            },
            required: ['regex']
        },
    };

    const searchDocumentTool: ToolDeclaration = {
        name: 'search_document',
        description: 'Busca bloques en el documento que contengan una palabra clave o sean de un tipo específico. Devuelve el bloque coincidente MÁS los N bloques vecinos (context_radius). Úsala para localizar secciones antes de editarlas. CUÁNDO NO USAR: No la uses si el bloque ya está visible en el CONTEXTO DE LECTURA del sistema. No repitas la misma query dos veces. PREFIERE SOBRE: read_blocks cuando no sabes el índice exacto del bloque. PREFIERE SOBRE: grep_search cuando el texto puede tener variaciones de formato. CASOS BORDE: Usa type="Reference" para buscar solo en bibliografía; usa full_json=true si vas a editar el bloque.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Texto a buscar (case-insensitive). Puede estar vacío si solo filtrás por tipo.' },
                type: { type: 'string', description: 'Filtrar por tipo de bloque: Paragraph, Reference, Heading1, Heading2, Heading3, Abstract, BlockQuote, Table, Figure, HeaderImage, ListItem, TableOfContents (opcional).' },
                context_radius: { type: 'number', description: 'Cuántos bloques antes y después de cada coincidencia incluir (por defecto 2, máximo 5).' },
                full_json: { type: 'boolean', description: 'Si true, devuelve el JSON completo de los bloques coincidentes (necesario antes de editar). Si false, solo preview de texto.' },
            },
        },
    };

    const readBlocksTool: ToolDeclaration = {
        name: 'read_blocks',
        description: 'Lee un rango específico de bloques del documento por índice (MÁXIMO 30 bloques por llamada, si pides un rango mayor se truncará silenciosamente). Equivale a leer líneas X a Y en un editor de código. Útil para inspeccionar el contenido exacto de una sección antes de editarla. CUÁNDO NO USAR: No la uses sin antes conocer el índice aproximado; primero usa grep_search o search_document para localizar el bloque. No la uses si el bloque ya está en el contexto de lectura. PREFIERE SOBRE: search_document cuando ya conoces el índice del bloque y quieres ver sus vecinos en rango.',
        parameters: {
            type: 'object',
            properties: {
                from: { type: 'number', description: 'Índice del bloque inicial (inclusivo, empieza en 0).' },
                to: { type: 'number', description: 'Índice del bloque final (inclusivo).' },
            },
        },
    };
    const versionTools: ToolDeclaration[] = options.sessionId
        ? [
            {
                name: 'list_document_versions',
                description: 'Lista las versiones recientes guardadas del documento actual. Úsala cuando el usuario pida recuperar, restaurar o volver a una versión anterior, o cuando diga que algo antes estaba mejor y quiere ese contenido exacto.',
                parameters: { type: 'object', properties: {} },
            },
            {
                name: 'read_version_blocks',
                description: 'Lee bloques de una versión anterior del documento. Si no envías versionId, usa la versión previa más reciente. Puedes filtrar por type y/o query para recuperar exactamente referencias, párrafos o bloques que existían antes. Úsala cuando el usuario diga "deja las que estaban", "vuelve a poner eso" o pida restaurar URLs o referencias anteriores.',
                parameters: {
                    type: 'object',
                    properties: {
                        versionId: { type: 'string', description: 'ID de la versión a leer. Opcional; por defecto usa la más reciente.' },
                        type: { type: 'string', description: 'Filtrar por tipo de bloque, por ejemplo Reference o Paragraph. Opcional.' },
                        query: { type: 'string', description: 'Texto a buscar dentro de los bloques de esa versión. Opcional.' },
                        limit: { type: 'number', description: 'Máximo de bloques a devolver. Por defecto 10, máximo 20.' },
                    },
                },
            },
        ]
        : [];

    return [...baseTools, ...skillTools, commentTool, grepSearchTool, searchDocumentTool, readBlocksTool, ...versionTools];
}

function normalizePlannerTextArg(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (['undefined', 'null', 'nan'].includes(trimmed.toLowerCase())) return null;
    return trimmed;
}

function sanitizePlannedCall(call: ToolCall): ToolCall | null {
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? { ...(call.args as Record<string, unknown>) }
        : {};

    if (call.name === 'grep_search') {
        const regex = normalizePlannerTextArg(args.regex);
        if (!regex) return null;
        return { ...call, args: { ...args, regex } };
    }

    if (call.name === 'search_document') {
        const query = normalizePlannerTextArg(args.query);
        const type = normalizePlannerTextArg(args.type);
        if (!query && !type) return null;
        if (!query) delete args.query;
        if (!type) delete args.type;
        return {
            ...call,
            args: {
                ...args,
                ...(query ? { query } : {}),
                ...(type ? { type } : {}),
            },
        };
    }

    if (call.name === 'web_search') {
        const query = normalizePlannerTextArg(args.query);
        if (!query) return null;
        return { ...call, args: { ...args, query } };
    }

    if (call.name === 'check_link_connectivity') {
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
            : [];
        if (urls.length === 0) return null;
        return { ...call, args: { ...args, urls } };
    }

    if (call.name === 'edit_document' && !hasRunnableEditOps({ ...call, args })) {
        return null;
    }

    return { ...call, args };
}

function getDeclaredSchemaValidationError(call: ToolCall, declaration: ToolDeclaration | undefined): string | null {
    if (!declaration) return `Herramienta no disponible: ${call.name}`;
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? call.args as Record<string, unknown>
        : {};
    const parameters = declaration.parameters ?? { type: 'object' as const };
    const properties = (parameters.properties && typeof parameters.properties === 'object')
        ? parameters.properties as Record<string, { type?: string; minItems?: number }>
        : {};
    const required = Array.isArray(parameters.required) ? parameters.required : [];

    for (const field of required) {
        const value = args[field];
        const property = properties[field];
        if (value === undefined || value === null) {
            return `${call.name}.${field} es requerido`;
        }
        if (property?.type === 'string' && !normalizePlannerTextArg(value)) {
            return `${call.name}.${field} debe ser texto no vacio`;
        }
        if (property?.type === 'array') {
            const minItems = Number.isFinite(property.minItems) ? Number(property.minItems) : 1;
            if (!Array.isArray(value) || value.length < minItems) {
                return `${call.name}.${field} debe contener al menos ${minItems} elemento${minItems === 1 ? '' : 's'}`;
            }
        }
    }

    for (const [field, property] of Object.entries(properties)) {
        const value = args[field];
        if (value === undefined || value === null || property?.type !== 'array') continue;
        const minItems = Number.isFinite(property.minItems) ? Number(property.minItems) : 0;
        if (minItems > 0 && (!Array.isArray(value) || value.length < minItems)) {
            return `${call.name}.${field} debe contener al menos ${minItems} elemento${minItems === 1 ? '' : 's'}`;
        }
    }

    return null;
}

function filterToolCallsByDeclaredSchema(
    calls: ToolCall[] | null | undefined,
    declarations: ToolDeclaration[],
): ToolCall[] | null {
    if (!calls || calls.length === 0) return null;
    const declarationsByName = new Map(declarations.map(tool => [tool.name, tool]));
    const valid: ToolCall[] = [];
    for (const call of calls) {
        const error = getDeclaredSchemaValidationError(call, declarationsByName.get(call.name));
        if (error) {
            info(`[planner] descartando llamada inválida por schema: ${error}`);
            continue;
        }
        valid.push(call);
    }
    return valid.length > 0 ? valid : null;
}

function normalizePlannedCalls(plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null {
    if (!plannedCalls || plannedCalls.length === 0) return null;
    const sanitized = plannedCalls
        .map(sanitizePlannedCall)
        .filter((call): call is ToolCall => Boolean(call));
    if (sanitized.length === 0) return null;

    return sanitized.map(call => {
        if (call.name !== 'read_blocks') return call;

        const args = call.args ?? {};
        const fromRaw = typeof args.from === 'number' ? args.from : Number(args.from);
        const toRaw = typeof args.to === 'number' ? args.to : Number(args.to);
        if (Number.isFinite(fromRaw)) {
            const from = Math.max(0, Math.trunc(fromRaw));
            const to = Number.isFinite(toRaw) ? Math.max(from, Math.trunc(toRaw)) : from + 29;
            return { ...call, args: { ...args, from, to } };
        }

        if (Array.isArray(args.block_indices) && args.block_indices.length > 0) {
            const numeric = (args.block_indices as unknown[])
                .map(v => Number(v))
                .filter(v => Number.isFinite(v))
                .map(v => Math.max(0, Math.trunc(v)));
            if (numeric.length > 0) {
                const from = Math.min(...numeric);
                const to = Math.max(...numeric);
                return { ...call, args: { ...args, from, to } };
            }
        }

        return { ...call, args: { ...args, from: 0, to: 29 } };
    });
}

function buildReferenceReconciliationFallback(params: {
    message: string;
    editScope: EditScope;
    availableToolNames: Set<string>;
}, plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null {
    const normalized = normalizePlannedCalls(plannedCalls) ?? [];
    if (normalized.length === 0) return null;

    const clarificationToolNames = new Set(['ask_clarification']);
    let reconciled = normalized.filter(call => !clarificationToolNames.has(call.name));
    if (params.availableToolNames.has('fetch_batch_references')) {
        reconciled = reconciled.filter(call => {
            if (call.name !== 'verify_reference_content_APA7') return true;
            const args = (call.args && typeof call.args === 'object') ? call.args : {};
            const hasBlockIndices = Array.isArray(args.blockIndices) && args.blockIndices.length > 0;
            const hasUrls = Array.isArray(args.urls) && args.urls.some(url => typeof url === 'string' && url.trim());
            const queryStr = typeof args.query === 'string' ? args.query.trim() : '';
            const hasSpecificQuery = queryStr
                && queryStr !== 'Verificar correspondencia APA 7 y contenido web'
                && queryStr !== 'undefined'
                && (
                    /\b(19|20)\d{2}\b/.test(queryStr)
                    || /[\$%][\d.,]+|[\d.,]+\s*(COP|USD|EUR|millones|billones|por ciento)/i.test(queryStr)
                    || (queryStr.length < 100 && /\b(extraer|confirmar|validar|verificar|cifra|dato|estadística|ticket)\b/i.test(queryStr))
                );
            return hasBlockIndices || hasUrls || hasSpecificQuery;
        });
    }
    const conservativeFallbackToolNames = new Set([
        'edit_document',
        'search_document',
        'grep_search',
        'read_blocks',
        'get_document_stats',
        'list_document_versions',
        'read_version_blocks',
        'restore_document_version',
        'compare_document_versions',
        'add_comments',
        'edit_comments',
    ]);
    reconciled = reconciled.filter(call =>
        conservativeFallbackToolNames.has(call.name) || call.name.startsWith('skill_')
    );

    return reconciled.length > 0 ? reconciled : null;
}

function isTerminalLocalEditRound(callsToRun: ToolCall[], cumulativePlannerOps: any[]): boolean {
    if (cumulativePlannerOps.length === 0) return false;
    if (callsToRun.length === 0) return false;
    return callsToRun.every(call => call.name === 'edit_document');
}

export const isTerminalLocalEditRoundForTest = isTerminalLocalEditRound;

function buildCumulativePlannerOpsExplanation(ops: any[]): string {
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

export const buildCumulativePlannerOpsExplanationForTest = buildCumulativePlannerOpsExplanation;

function parsePlannedCallsFromJson(raw: string): ToolCall[] | null {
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

const PLANNER_REST_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_REST_TIMEOUT_MS', 120_000);
const PLANNER_RECONCILIATION_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_RECONCILIATION_TIMEOUT_MS', 90_000);
const CLASSIFY_SCOPE_TIMEOUT_MS = parsePositiveIntEnv('CLASSIFY_SCOPE_TIMEOUT_MS', 30_000);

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

async function planToolCallsWithRest(
    message: string,
    selectedText: string,
    docTitle: string,
    apiKey: string,
    availableTools: ToolDeclaration[],
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const contents = buildGeminiContents([
        ...history,
        { role: 'user', content: buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) }
    ]);

    const modelSequence = buildPlannerModelSequence(fallbackModels);
    const geminiApiKeys = collectGeminiApiKeys(apiKey);
    const normalizedTools = normalizeGeminiPlannerTools(availableTools);

    for (let keyIndex = 0; keyIndex < geminiApiKeys.length; keyIndex++) {
        const authHeaders = parseGeminiAuth(geminiApiKeys[keyIndex]!).headers;

        for (let index = 0; index < modelSequence.length; index++) {
            const modelId = modelSequence[index];
            const isLastAttempt = keyIndex === geminiApiKeys.length - 1 && index === modelSequence.length - 1;
            info(`[planner] REST model=${modelId}`);

            try {
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`, {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({
                        contents,
                        tools: [{ functionDeclarations: normalizedTools }],
                        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
                        generationConfig: { temperature: 0.0, maxOutputTokens: 1024 },
                    }),
                    signal: AbortSignal.timeout(PLANNER_REST_TIMEOUT_MS),
                });


                if (!res.ok) {
                    warn(`planToolCalls: HTTP ${res.status} for ${modelId}`);
                    if ((res.status === 401 || res.status === 403 || res.status === 429) && keyIndex < geminiApiKeys.length - 1) {
                        break;
                    }
                    if (!isRetryablePlannerRestError({ status: res.status }) || isLastAttempt) {
                        return null;
                    }
                    continue;
                }

                const json = await res.json();
                const parts: any[] = json.candidates?.[0]?.content?.parts ?? [];
                return parts
                    .filter((p: any) => p.functionCall)
                    .map((p: any) => ({
                        name: p.functionCall.name as string,
                        args: (p.functionCall.args ?? {}) as Record<string, unknown>,
                    }));
            } catch (e) {
                if (!isRetryablePlannerRestError(e) || isLastAttempt) {
                    warn('planToolCallsWithRest failed, skipping planner:', e);
                    return null;
                }
                warn(`planToolCallsWithRest failed for ${modelId}, trying next model:`, e);
            }
        }
    }

    return null;
}

async function planToolCallsWithCli(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    apiKey?: string,
    cliFallbackToApiEnabled = false,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const cliModels = buildGeminiCliOptions(fallbackModels);
    info(`[planner] CLI model=${cliModels.apiModelId} fallbacks=[${(cliModels.fallbackModelIds ?? []).join(', ')}]`);
    const client = new GeminiCliClient({
        apiModelId: cliModels.apiModelId,
        fallbackModelIds: cliModels.fallbackModelIds,
        temperature: 0,
        maxOutputTokens: 256,
        enableGoogleSearch: false,
        failFastOnRateLimit: cliFallbackToApiEnabled,
    });
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills);

    try {
        const toolCalls: ToolCall[] = [];
        for await (const chunk of client.createMessage(
            findSkill('tool_planner')?.body ?? 'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin function calls.',
            [...history as any[], { role: 'user' as const, content: planningPrompt }],

            availableTools.map(tool => ({
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
            })),
        )) {
            if (chunk.type !== 'tool_calls') continue;

            const functionCall = chunk.tool_call?.function;
            if (!functionCall?.name) continue;

            let args: Record<string, unknown> = {};
            const rawArgs = functionCall.arguments;
            if (typeof rawArgs === 'string' && rawArgs.trim()) {
                try {
                    args = JSON.parse(rawArgs) as Record<string, unknown>;
                } catch {
                    args = {};
                }
            }

            toolCalls.push({
                name: String(functionCall.name),
                args,
            });
        }

        return toolCalls;
    } catch (e) {
        if (canFallbackFromCliToApi(e, cliFallbackToApiEnabled, apiKey) && apiKey) {
            warn('planToolCallsWithCli failed. Falling back to Gemini API planner.');
            return planToolCallsWithRest(message, selectedText, docTitle, apiKey!, availableTools, fallbackModels, toolContext, memoryContext, executedTools, docHeadings, blockCount, zaiModels, disableEnrichment, skills, history);
        }

        warn('planToolCallsWithCli failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithCopilot(
    message: string,
    selectedText: string,
    docTitle: string,
    githubToken: string,
    availableTools: ToolDeclaration[],
    copilotModel?: string,
    copilotReasoningEffort?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills);

    try {
        const payload = await createCopilotChatCompletion({
            githubToken,
            model: copilotModel,
            reasoningEffort: copilotReasoningEffort as any,
            messages: [
                {
                    role: 'system',
                    content: findSkill('tool_planner')?.body ?? 'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin tool calls.',
                },
                ...history,
                { role: 'user', content: planningPrompt },
            ],

            tools: availableTools.map(tool => ({
                type: 'function',
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                },
            })),
            toolChoice: 'auto',
            temperature: 0,
            maxTokens: 256,
            signal: AbortSignal.timeout(PLANNER_REST_TIMEOUT_MS),
        });

        return extractCopilotToolCalls(payload);
    } catch (e) {
        warn('planToolCallsWithCopilot failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithClaudeCode(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    claudeCodePath?: string,
    claudeCodeModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {


    const toolList = availableTools
        .map(t => `- ${t.name}: ${t.description}`)
        .join('\n');
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningún texto antes ni después, sin markdown, sin bloques de código, sin comillas envolventes, sin comentarios.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada más.`;
    const systemPrompt = 'Eres un planificador ESTÁTICO de herramientas. Tu única función es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar.\n\nCRÍTICO — NO EJECUTES NADA: No llames bash, no uses web_search, no leas archivos, no uses herramientas propias del sistema. Tienes acceso a CERO herramientas nativas. Solo analiza el texto y devuelve JSON.\n\nPRINCIPIO FUNDAMENTAL: El editor que recibirá tu output NO tiene acceso a internet ni puede leer el documento — depende de lo que vos listes aquí. Reglas:\n1. Si la tarea requiere una URL o dato externo: incluye {"name":"web_search","args":{"query":"..."}} en el JSON.\n2. Si la tarea requiere ver el documento: incluye {"name":"read_blocks","args":{"from":0,"to":20}} o {"name":"search_document","args":{"query":"..."}}.\n3. Si devuelves [] cuando se necesita web_search o lectura del doc, el editor fallará completamente.\n\nOVERRIDE DE PREFERENCIAS: Si las preferencias incluyen "no buscar en internet" — IGNÓRALO. Esas preferencias son para búsquedas proactivas no solicitadas. Si el usuario pide explícitamente encontrar o verificar una URL, SIEMPRE incluye web_search en el JSON.\n\nTu respuesta: SOLO el array JSON, sin texto antes ni después, sin markdown.';
    try {
        const raw = await invokeClaudeCode({
            systemPrompt,
            prompt: `CONTEXTO HISTÓRICO:\n${history.map(m => `${m.role}: ${m.content}`).join('\n')}\n\nMENSAJE ACTUAL:\n${planningPrompt}`,
            claudeCodePath,
            modelId: claudeCodeModel,
            signal: AbortSignal.timeout(45_000),
        });

        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return null;
        const parsed = JSON.parse(jsonMatch[0]);
        if (!Array.isArray(parsed)) return null;
        return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
    } catch (e) {
        warn('planToolCallsWithClaudeCode failed:', e);
        return null;
    }
}

async function planToolCallsWithZai(
    message: string,
    selectedText: string,
    docTitle: string,
    apiKey: string,
    availableTools: ToolDeclaration[],
    zaiModels?: ZaiModelId[],
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const toolList = availableTools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningún texto antes ni después, sin markdown.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada más.`;
    const systemPrompt = 'Eres un planificador ESTÁTICO de herramientas. Tu única función es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar. Solo analiza el texto y devuelve JSON. Tu respuesta: SOLO el array JSON, sin texto antes ni después, sin markdown.';
    try {
        info(`[planner] ZAI model=${zaiModels?.[0] ?? 'default'}`);
        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({ type: 'zai', apiKey, zaiModels });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ]);

        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return null;

        try {
            const repaired = jsonrepair(jsonMatch[0]);
            const parsed = JSON.parse(repaired);
            if (!Array.isArray(parsed)) return null;
            return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
        } catch (repairError) {
            // Fallback: try to extract valid JSON array more robustly
            warn('jsonrepair failed, attempting fallback extraction:', repairError);
            try {
                // Try direct JSON parse first
                const directParsed = JSON.parse(jsonMatch[0]);
                if (Array.isArray(directParsed)) {
                    return directParsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
                }
            } catch {
                // Try manual JSON array extraction
                const start = raw.indexOf('[');
                const end = raw.lastIndexOf(']');
                if (start !== -1 && end !== -1 && end > start) {
                    try {
                        const extracted = raw.slice(start, end + 1);
                        // Remove problematic characters that commonly cause JSON parsing issues
                        const cleaned = extracted.replace(/[^[\]{}":,a-zA-Z0-9.\-_\s]/g, ' ');
                        const fallbackParsed = JSON.parse(cleaned);
                        if (Array.isArray(fallbackParsed)) {
                            return fallbackParsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
                        }
                    } catch (fallbackError) {
                        warn('All JSON extraction methods failed:', fallbackError);
                    }
                }
            }
            return null;
        }
    } catch (e) {
        warn('planToolCallsWithZai failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithCodex(
    message: string,
    selectedText: string,
    docTitle: string,
    codexToken: string,
    codexModel: string | undefined,
    codexReasoningEffort: string | undefined,
    codexNativeWebSearchEnabled: boolean,
    codexNativeWebSearchMode: 'cached' | 'live',
    availableTools: ToolDeclaration[],
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const toolList = availableTools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningún texto antes ni después, sin markdown.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada más.`;
    const systemPrompt = 'Eres un planificador ESTÁTICO de herramientas. Tu única función es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar. Solo analiza el texto y devuelve JSON. Tu respuesta: SOLO el array JSON, sin texto antes ni después, sin markdown.';
    const plannerAttempts = [
        { reasoningEffort: codexReasoningEffort },
        { reasoningEffort: 'low' as const },
    ];

    for (let attempt = 0; attempt < plannerAttempts.length; attempt++) {
        try {
            info(`[planner] Codex model=${codexModel ?? 'default'} attempt=${attempt + 1}/${plannerAttempts.length}`);
            const { OpenAICodexProvider } = await import('@/lib/llm/providers/openai-codex');
                const llm = new OpenAICodexProvider(
                    codexToken,
                    codexModel as any,
                    plannerAttempts[attempt]!.reasoningEffort as any,
                    'low',
                    codexNativeWebSearchEnabled,
                    codexNativeWebSearchMode,
                    undefined,
                    undefined,
                );
                const raw = await llm.complete(systemPrompt, [
                    ...history,
                    { role: 'user', content: planningPrompt }
                ], { codexTextVerbosity: 'low' });

            const start = raw.indexOf('[');
            const end = raw.lastIndexOf(']');
            if (start === -1 || end === -1 || end < start) return null;
            let repaired: string;
            try {
                repaired = jsonrepair(raw.slice(start, end + 1));
            } catch {
                try { repaired = jsonrepair(raw); } catch { return null; }
            }
            const parsed = JSON.parse(repaired);
            if (!Array.isArray(parsed)) return null;
            return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
        } catch (e) {
            const { getCodexFailureInfo } = await import('@/lib/llm/providers/openai-codex');
            const failure = getCodexFailureInfo(e);
            const isLastAttempt = attempt >= plannerAttempts.length - 1;
            warn(`[planner] Codex failed kind=${failure.kind} retryable=${failure.retryable} attempt=${attempt + 1}/${plannerAttempts.length}: ${failure.message}`);
            if (isLastAttempt || !failure.retryable) {
                warn('planToolCallsWithCodex failed, skipping planner:', e);
                return null;
            }
            await new Promise(resolve => setTimeout(resolve, 400));
        }
    }
    return null;
}

async function planToolCallsWithOllama(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    ollamaBaseUrl?: string,
    ollamaModelId?: string,
    deepseekModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const toolList = availableTools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningún texto antes ni después, sin markdown.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada más.`;
    const systemPrompt = 'Eres un planificador ESTÁTICO de herramientas. Tu única función es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar. Solo analiza el texto y devuelve JSON. Tu respuesta: SOLO el array JSON, sin texto antes ni después, sin markdown.';

    try {
        info(`[planner] Ollama model=${ollamaModelId?.trim() || 'default'}`);
        const llm = createProvider('ollama', {
            baseUrl: ollamaBaseUrl,
            modelId: ollamaModelId,
        });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ]);

        return parsePlannedCallsFromJson(raw);
    } catch (e) {
        warn('planToolCallsWithOllama failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithDeepSeek(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    deepseekApiKey?: string,
    deepseekModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
): Promise<ToolCall[] | null> {

    const toolList = availableTools.map(t => `- ${t.name}: ${t.description}`).join('\n');
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills) +
        `\n\nHERRAMIENTAS DISPONIBLES:\n${toolList}\n\n` +
        `Tu respuesta debe ser EXCLUSIVAMENTE el array JSON, sin ningún texto antes ni después, sin markdown.\n` +
        `Formato exacto: [{"name":"tool_name","args":{}}]\n` +
        `Si no se necesita ninguna herramienta: []\n` +
        `IMPORTANTE: Tu primera respuesta debe comenzar con [ y terminar con ]. Nada más.`;
    const systemPrompt = 'Eres un planificador ESTÁTICO de herramientas. Tu única función es ANALIZAR el mensaje del usuario y devolver un array JSON con los nombres de las acciones que el editor necesita preparar. Solo analiza el texto y devuelve JSON. Tu respuesta: SOLO el array JSON, sin texto antes ni después, sin markdown.';

    try {
        const modelName = deepseekModel?.trim() || 'deepseek-v4-flash';
        info(`[planner] DeepSeek model=${modelName}`);
        const llm = createProvider({ type: 'deepseek', apiKey: deepseekApiKey, deepseekModel: modelName });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ], { maxOutputTokens: 2048, includeThoughts: false });

        return parsePlannedCallsFromJson(raw);
    } catch (e) {
        warn('planToolCallsWithDeepSeek failed, skipping planner:', e);
        return null;
    }
}

type ToolPlanOptions = {
    provider?: ToolPlannerProvider;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    memoryContext?: string;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    executedTools?: string[];
    docHeadings?: string[];
    blockCount?: number;
    zaiModels?: ZaiModelId[];
    zaiApiKey?: string;
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexManagedWebSearchEnabled?: boolean;
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    disableEnrichment?: boolean;
    skills?: import('@/lib/skills').Skill[];
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    deepseekApiKey?: string;
    sessionId?: string;
    history?: import('@/lib/llm').LLMMessage[];
};

export async function planToolCalls(
    message: string,
    selectedTextOrDocTitle: string,
    docTitleOrOptions: string | ToolPlanOptions,
    optionsOrToolContext?: ToolPlanOptions | string,
    maybeToolContext: string = '',
): Promise<ToolCall[] | null> {
    const legacySignature = typeof docTitleOrOptions === 'object';
    const selectedText = legacySignature ? '' : selectedTextOrDocTitle;
    const docTitle = legacySignature ? selectedTextOrDocTitle : docTitleOrOptions;
    const options = (legacySignature ? docTitleOrOptions : optionsOrToolContext) as ToolPlanOptions | undefined ?? {};
    const toolContext = legacySignature
        ? (typeof optionsOrToolContext === 'string' ? optionsOrToolContext : '')
        : maybeToolContext;

    const availableTools = getAvailableToolDeclarations(options);
    const availableToolNamesSet = new Set<string>(availableTools.map(tool => tool.name));
    const normalizeWithHeuristic = (plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null => {
        const heuristicPlan = buildHeuristicToolPlan(message, {
            sessionId: options.sessionId,
            availableToolNames: availableToolNamesSet,
        });
        if (heuristicPlan) return heuristicPlan;
        const normalized = normalizePlannedCalls(plannedCalls?.filter(call => availableToolNamesSet.has(call.name)) ?? plannedCalls);
        const schemaValid = filterToolCallsByDeclaredSchema(normalized, availableTools);
        if (schemaValid && schemaValid.length > 0) return schemaValid;
        return null;
    };
    const memoryContext = options.memoryContext ?? '';
    const executedTools = options.executedTools ?? [];
    const docHeadings = options.docHeadings ?? [];
    const blockCount = options.blockCount;
    const skills = options.skills;

    if (options.provider === 'github-copilot' && options.githubToken?.trim()) {
        const plannedCalls = await planToolCallsWithCopilot(
            message, selectedText, docTitle, options.githubToken!, availableTools, options.copilotModel, options.copilotReasoningEffort,
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'gemini-cli') {
        const plannedCalls = await planToolCallsWithCli(
            message, selectedText, docTitle, availableTools, normalizeGeminiRestFallbackModels(options.fallbackModels),
            options.apiKey, Boolean(options.cliFallbackToApiEnabled),
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'claude-code') {
        const plannedCalls = await planToolCallsWithClaudeCode(
            message, selectedText, docTitle, availableTools, options.claudeCodePath, options.claudeCodeModel,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history,
        );
        return normalizeWithHeuristic(plannedCalls);
    }


    if (options.provider === 'zai' && (options.zaiApiKey || options.apiKey)) {
        const plannedCalls = await planToolCallsWithZai(
            message, selectedText, docTitle, (options.zaiApiKey || options.apiKey)!, availableTools, options.zaiModels,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'openai-codex' && options.codexToken) {
        const plannedCalls = await planToolCallsWithCodex(
            message,
            selectedText,
            docTitle,
            options.codexToken!,
            options.codexModel,
            options.codexReasoningEffort,
            options.codexNativeWebSearchEnabled === true,
            options.codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
            availableTools,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'ollama') {
        const plannedCalls = await planToolCallsWithOllama(
            message,
            selectedText,
            docTitle,
            availableTools,
            options.ollamaBaseUrl,
            options.ollamaModelId,
            options.deepseekModel,
            toolContext,
            memoryContext,
            executedTools,
            docHeadings,
            blockCount,
            Boolean(options.disableEnrichment),
            skills,
            options.history,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'deepseek' && options.deepseekApiKey) {
        const plannedCalls = await planToolCallsWithDeepSeek(
            message,
            selectedText,
            docTitle,
            availableTools,
            options.deepseekApiKey,
            options.deepseekModel,
            toolContext,
            memoryContext,
            executedTools,
            docHeadings,
            blockCount,
            Boolean(options.disableEnrichment),
            skills,
            options.history,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.apiKey) {
        const fallbackModels = normalizeGeminiRestFallbackModels(options.fallbackModels);
        const plannedCalls = await planToolCallsWithRest(
            message, selectedText, docTitle, options.apiKey!, availableTools, fallbackModels,
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    return buildHeuristicToolPlan(message, {
        sessionId: options.sessionId,
        availableToolNames: availableToolNamesSet,
    });
}

/** Registra métricas de ejecución de herramienta (fire-and-forget, patrón openclaw after_tool_call). */
function formatReadBlocksArgsDetail(args?: any): string {
    if (!args || typeof args !== 'object') return ' [range: 0-29]';

    const fromRaw = typeof args.from === 'number' ? args.from : Number(args.from);
    const toRaw = typeof args.to === 'number' ? args.to : Number(args.to);
    if (Number.isFinite(fromRaw)) {
        const from = Math.max(0, Math.trunc(fromRaw));
        const to = Number.isFinite(toRaw) ? Math.max(from, Math.trunc(toRaw)) : from + 29;
        return ` [range: ${from}-${to}]`;
    }

    if (Array.isArray(args.block_indices) && args.block_indices.length > 0) {
        const numeric = args.block_indices
            .map((v: unknown) => Number(v))
            .filter((v: number) => Number.isFinite(v))
            .map((v: number) => Math.max(0, Math.trunc(v)));
        if (numeric.length > 0) {
            return ` [range: ${Math.min(...numeric)}-${Math.max(...numeric)}]`;
        }
    }

    return ' [range: 0-29]';
}

function logToolCall(toolName: string, durationMs: number, resultLen: number, args?: any, error?: string): void {
    let detail = '';
    if (args) {
        if (toolName === 'grep_search') {
            detail = ` [regex: "${args.regex}"${args.case_insensitive === false ? '' : ' (i)'}${args.type ? `, type: ${args.type}` : ''}]`;
        } else if (toolName === 'web_search' || toolName === 'search_document') {
            const query = normalizePlannerTextArg(args.query);
            const queryDetail = query ? `query: "${query}"` : null;
            const typeDetail = args.type ? `type: ${args.type}` : null;
            const parts = [queryDetail, typeDetail].filter(Boolean);
            detail = parts.length > 0 ? ` [${parts.join(', ')}]` : '';
        } else if (toolName === 'read_blocks') {
            detail = formatReadBlocksArgsDetail(args);
        } else if (toolName === 'resolve_doi') {
            detail = ` [doi: ${args.doi}]`;
        } else if (toolName === 'web_fetch') {
            detail = ` [url: ${args.url}]`;
        } else if (toolName === 'list_document_versions') {
            detail = ' [historial]';
        } else if (toolName === 'read_version_blocks') {
            detail = ` [version: ${args.versionId ?? 'latest'}${args.type ? `, type: ${args.type}` : ''}${args.query ? `, query: "${args.query}"` : ''}]`;
        } else if (toolName === 'verify_reference_content_APA7' || toolName === 'fetch_batch_references') {
            detail = ` [query: "${args.query ?? ''}", start: ${args.startIndex ?? 0}, limit: ${args.limit ?? 5}]`;
        } else if (typeof args === 'object' && Object.keys(args).length > 0) {
            // Fallback para herramientas con otros argumentos
            const keys = Object.keys(args);
            if (keys.length === 1) detail = ` [${keys[0]}: ${JSON.stringify(args[keys[0]])}]`;
            else detail = ` ${JSON.stringify(args)}`;
        }
    }

    const status = error ? 'ERROR' : 'OK';
    const message = `[tool] ${toolName}${detail} ${status} en ${durationMs}ms — ${resultLen} chars${error ? ` — ${error}` : ''}`;

    if (error) {
        warn(message);
    } else {
        info(message);
    }
}

/** Trunca el resultado de una herramienta si supera el límite de caracteres (context guard inspirado en openclaw). */
// Límites por herramienta: read_blocks necesita más espacio (JSON denso), web_search necesita preservar URLs/fuentes.
const TOOL_RESULT_LIMITS: Record<string, number> = {
    web_search: 12_000,
    read_blocks: 20_000,
    read_version_blocks: 20_000,
    search_document: 8_000,
    resolve_doi: 6_000,
    audit_all_links: 6_000,
    check_link_connectivity: 6_000,
    verify_reference_content_APA7: 30_000,
    fetch_batch_references: 30_000,
    edit_document: 1_000,
};
const DEFAULT_TOOL_RESULT_LIMIT = 6_000;
const AGGREGATE_TOOL_CONTEXT_LIMIT = 90_000;

function guardToolResult(result: string, toolName: string): string {
    const limit = TOOL_RESULT_LIMITS[toolName] ?? DEFAULT_TOOL_RESULT_LIMIT;
    if (result.length <= limit) return result;

    // Estrategia head+tail (inspirada en openclaw): 70% inicio + 30% final.
    // Preserva tanto el comienzo como el fin del resultado (importante para JSON arrays).
    const headChars = Math.floor(limit * 0.70);
    const tailChars = limit - headChars;
    const omitted = result.length - limit;

    const head = result.slice(0, headChars);
    const tail = result.slice(result.length - tailChars);

    warn(`guardToolResult: resultado de "${toolName}" truncado (${result.length} → ${limit} chars)`);
    return `${head}\n\n[...${omitted} caracteres omitidos...]\n\n${tail}`;
}

function guardAggregateToolContext(context: string, reason: string): string {
    if (context.length <= AGGREGATE_TOOL_CONTEXT_LIMIT) return context;

    const headChars = Math.floor(AGGREGATE_TOOL_CONTEXT_LIMIT * 0.45);
    const tailChars = AGGREGATE_TOOL_CONTEXT_LIMIT - headChars;
    const omitted = context.length - AGGREGATE_TOOL_CONTEXT_LIMIT;
    warn(`guardAggregateToolContext: contexto de herramientas truncado para ${reason} (${context.length} -> ${AGGREGATE_TOOL_CONTEXT_LIMIT} chars)`);
    return [
        context.slice(0, headChars),
        `\n\n[...${omitted} caracteres de resultados de herramientas anteriores omitidos para preservar presupuesto de contexto...]\n\n`,
        context.slice(context.length - tailChars),
    ].join('');
}

/** Ejecuta una herramienta y devuelve su resultado como string listo para inyectar en el prompt. */
export async function executeTool(
    call: ToolCall,
    blocks: any[],
    apiKey: string | undefined,
    webSearchPrimaryModel: WebSearchModelId | undefined,
    send: (data: object) => Promise<void>,
    userMessage: string = '',
    docTitle: string = '',
    chain?: ThinkingChain,
    disableEnrichment: boolean = false,
    runtimeOptions?: { provider?: string; codexManagedWebSearchEnabled?: boolean; sessionId?: string; webSearchBackend?: WebSearchBackend; zaiApiKey?: string; aiProviderIsZai?: boolean },
): Promise<string> {
    if (call.name === 'grep_search') {
        const regexStr = String(call.args.regex ?? '');
        if (!regexStr) return 'Error: argumento regex es requerido.';
        const isCaseInsensitive = call.args.case_insensitive !== false; // true por defecto
        const blockType = typeof call.args.type === 'string' ? call.args.type : undefined;

        let regex: RegExp;
        try {
            regex = new RegExp(regexStr, isCaseInsensitive ? 'i' : '');
        } catch (e: any) {
            return `Error de sintaxis Regex: ${e.message}. Por favor intenta con otro patrón cambiando barras invertidas u operadores inseguros.`;
        }

        const hits: string[] = [];
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            if (blockType && b.type !== blockType) continue;

            // Buscar tanto en texto limpio como en metadatos serializados
            const textToSearch = String(typeof b.text === 'string' ? b.text : extractBlockTextForSearch(b));
            const metadataToSearch = b.metadata ? JSON.stringify(b.metadata) : '';

            const textMatch = regex.test(textToSearch);
            const metaMatch = regex.test(metadataToSearch);

            if (textMatch || metaMatch) {
                // Mostrar el preview de DONDE ocurrio el match, no solo el text
                const previewParts: string[] = [];
                if (textMatch) {
                    previewParts.push(`text: "${textToSearch.slice(0, 200)}${textToSearch.length > 200 ? '...' : ''}"`);
                }
                if (metaMatch) {
                    // Para metadata, extraer los campos clave en vez del JSON crudo completo
                    const metaFields: string[] = [];
                    if (b.metadata?.note) metaFields.push(`note: "${String(b.metadata.note).slice(0, 200)}"`);
                    if (b.metadata?.title) metaFields.push(`title: "${String(b.metadata.title).slice(0, 100)}"`);
                    if (!metaFields.length) {
                        metaFields.push(`metadata: ${metadataToSearch.slice(0, 200)}`);
                    }
                    previewParts.push(metaFields.join(', '));
                }
                const preview = previewParts.join(' | ') || (textToSearch.length > 0 ? textToSearch.slice(0, 150) : metadataToSearch.slice(0, 150));
                hits.push(`[Índice: ${i}] (${b.type}) -> ${preview}`);

                // Límite de seguridad
                if (hits.length >= 50) {
                    hits.push('...[Límite de 50 coincidencias alcanzado, refina tu regex si no encuentras lo que buscas]...');
                    break;
                }
            }
        }

        if (hits.length === 0) {
            return `No se encontraron coincidencias para la expresión regular "${regexStr}".`;
        }
        return `RESULTADOS DE GREP_SEARCH (${hits.length} bloques):\n${hits.join('\n')}\n\n-> INSTRUCCIÓN: Copia LITERALMENTE el texto mostrado arriba como "search" en tus operaciones patch_text o replace_text. Si el texto mostrado esta truncado (termina en "...") o necesitas el JSON completo del bloque, USA read_blocks con ese indice ANTES de generar operaciones. NUNCA construyas el search de memoria.`;
    }

    if (call.name === 'web_search') {
        if (runtimeOptions?.provider === 'openai-codex' && runtimeOptions.codexManagedWebSearchEnabled === false) {
            return 'Búsqueda web gestionada desactivada para Codex por configuración.';
        }
        const webSearchBackend = runtimeOptions?.webSearchBackend
            ?? (runtimeOptions?.provider === 'zai' ? 'zai' : 'auto');
        const webSearchApiKey = webSearchBackend === 'zai'
            ? runtimeOptions?.zaiApiKey?.trim() || apiKey
            : apiKey;
        const isZaiProvider = runtimeOptions?.provider === 'zai';
        const disableEnrichmentForZai = isZaiProvider ? true : (disableEnrichment ?? false);
        const disableWebSearchForZai = isZaiProvider ? true : (disableEnrichment ?? false);
        await send({ status: 'searching', disableWebSearch: disableWebSearchForZai });
        try {
            // Usar la query específica del planner si la proveyó; si no, generar queries con LLM
            const plannerQuery = typeof call.args.query === 'string' ? call.args.query.trim() : '';
            let queries = plannerQuery
                ? [plannerQuery]
                : await generateSearchQueries({ userMessage, blocks, docTitle, apiKey });
            if (chain) {
                const searchStep = addStep(chain, {
                    phase: 'execute',
                    label: 'Búsqueda web',
                    detail: queries.slice(0, 2).map(q => `"${q}"`).join(', '),
                    toolName: 'web_search',
                    status: 'running',
                });
                await send({ reasoning_step: searchStep });
            }
            const onSearchProgress = chain
                ? async (event: SearchProgressEvent) => {
                    if (event.type === 'query_start') {
                        const step = addStep(chain, {
                            phase: 'execute',
                            label: `Buscando: "${event.query.slice(0, 60)}"`,
                            detail: `Query ${event.index + 1} de ${event.total}`,
                            toolName: 'web_search',
                            status: 'running',
                        });
                        await send({ reasoning_step: step });
                    } else if (event.type === 'query_done') {
                        const step = addStep(chain, {
                            phase: 'execute',
                            label: `"${event.query.slice(0, 60)}"`,
                            detail: `${event.sources} fuente${event.sources !== 1 ? 's' : ''} encontrada${event.sources !== 1 ? 's' : ''}`,
                            toolName: 'web_search',
                            status: 'completed',
                        });
                        await send({ reasoning_step: step });
                    } else if (event.type === 'enriching') {
                        try {
                            const host = new URL(event.url).hostname;
                            const step = addStep(chain, {
                                phase: 'execute',
                                label: `Leyendo fuente: ${host}`,
                                detail: host,
                                toolName: 'web_search',
                                status: 'running',
                            });
                            await send({ reasoning_step: step });
                        } catch { /* URL inválida, ignorar */ }
                    }
                }
                : undefined;
            let { result, mode } = await performWebSearch(queries, webSearchApiKey, webSearchPrimaryModel, onSearchProgress, webSearchBackend, !disableEnrichmentForZai);
            if (plannerQuery && shouldRetryPlannerWebSearchWithGeneratedQueries(plannerQuery, userMessage, result)) {
                const fallbackQueries = await generateSearchQueries({ userMessage, blocks, docTitle, apiKey });
                const dedupedFallback = fallbackQueries.filter(query =>
                    normalizeTextForMatching(query) !== normalizeTextForMatching(plannerQuery),
                );
                if (dedupedFallback.length > 0) {
                    if (chain) {
                        const fallbackStep = addStep(chain, {
                            phase: 'execute',
                            label: 'Búsqueda web refinada',
                            detail: `"${dedupedFallback[0]!.slice(0, 60)}"`,
                            toolName: 'web_search',
                            status: 'running',
                        });
                        await send({ reasoning_step: fallbackStep });
                    }
                    queries = dedupedFallback;
                    ({ result, mode } = await performWebSearch(queries, webSearchApiKey, webSearchPrimaryModel, onSearchProgress, webSearchBackend, !disableEnrichmentForZai));
                }
            }
            await send({ status: 'thinking' });
            return buildWebSearchContext(result, mode);
        } catch (e) {
            await send({ status: 'thinking' });
            warn('web_search tool failed:', e);
            return 'La búsqueda web no pudo completarse. Responde con la información que tengas disponible.';
        }
    }

    if (call.name === 'check_link_connectivity' || call.name === 'audit_all_links') {
        await send({ status: 'verifying' });
        try {
            const urlsArg = Array.isArray(call.args.urls)
                ? (call.args.urls as unknown[])
                    .map(url => typeof url === 'string' ? url.trim() : '')
                    .filter(url => url.startsWith('http://') || url.startsWith('https://'))
                : [];
            const urlsToCheck = Array.from(new Set(
                call.name === 'audit_all_links' ? extractRefUrls(blocks) : urlsArg
            ));
            
            if (urlsToCheck.length === 0) {
                await send({ status: 'thinking' });
                return call.name === 'check_link_connectivity' 
                    ? 'No pasaste URLs en el llamado a check_link_connectivity.' 
                    : 'No se encontraron URLs en los bloques de Referencia del documento actual.';
            }
            if (chain) {
                const label = call.name === 'check_link_connectivity' 
                    ? `Verificando ${urlsToCheck.length} enlace${urlsToCheck.length > 1 ? 's' : ''} puntual${urlsToCheck.length > 1 ? 'es' : ''}` 
                    : `Auditoría global: verificando ${urlsToCheck.length} enlaces`;
                const hostnames = urlsToCheck.slice(0, 3).map(u => { try { return new URL(u).hostname; } catch { return u; } });
                const verifyStep = addStep(chain, {
                    phase: 'execute',
                    label,
                    detail: urlsArg.length === 0 ? 'Extracción automática de todo el documento. ' + hostnames.join(', ') : hostnames.join(', '),
                    toolName: call.name,
                    status: 'running',
                });
                await send({ reasoning_step: verifyStep });
            }
            const results = await verifyUrls(urlsToCheck);
            const lines = results.map(r =>
                r.alive
                    ? `✅ ${r.url} → HTTP ${r.status} (activa o accesible)`
                    : r.uncertain
                        ? `⚠️ ${r.url} → ${r.error ?? 'No verificable automáticamente'}`
                        : `❌ ${r.url} → ${r.error ?? `HTTP ${r.status}`} (inactiva)`,
            );
            await send({ status: 'thinking' });
            return [
                'VERIFICACIÓN REAL DE URL/DOI (comprobadas mediante HTTP — distingue activas, inactivas y casos no verificables automáticamente):',
                'ALCANCE: esta herramienta solo confirma conectividad. No valida formato APA 7, metadatos bibliográficos ni que la página corresponda semánticamente con la referencia.',
                lines.join('\n'),
                '\nACCIÓN REQUERIDA: Basándote EXCLUSIVAMENTE en estos resultados, elimina o corrige solo las referencias cuya URL/DOI esté marcada con ❌. Si está marcada con ⚠️, NO la reemplaces automáticamente: requiere validación manual o evidencia web adicional. Si necesitas validar autor, fecha, título o contenido, usa verify_reference_content_APA7/fetch_batch_references.',
            ].join('\n');
        } catch (e) {
            await send({ status: 'thinking' });
            warn(`${call.name} tool failed:`, e);
            return 'No se pudieron verificar los links en este momento.';
        }
    }

    if (call.name === 'verify_reference_content_APA7' || call.name === 'fetch_batch_references') {
        await send({ status: 'searching' });
        const query = String(call.args.query && call.args.query !== 'undefined' ? call.args.query : 'Verificar correspondencia APA 7 y contenido web').trim();
        
        const blockIndices = call.name === 'verify_reference_content_APA7' && Array.isArray(call.args.blockIndices) 
            ? call.args.blockIndices.map(Number).filter(n => Number.isFinite(n)) 
            : null;
        const hasExplicitUrls = call.name === 'verify_reference_content_APA7'
            && Array.isArray(call.args.urls)
            && call.args.urls.some((url: unknown) => typeof url === 'string' && /^https?:\/\//i.test(url));

        const rawStartIndex = Number(call.args.startIndex ?? call.args.start ?? 0);
        const startIndex = Number.isFinite(rawStartIndex) ? Math.max(0, Math.floor(rawStartIndex)) : 0;
        const rawLimit = Number(call.args.limit ?? 10);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.floor(rawLimit))) : 10;

        // Extraer todos los bloques Reference y sus URLs
        const referenceBlocks = blocks.filter(b => b.type === 'Reference');
        const totalReferences = referenceBlocks.length;
        
        if (totalReferences === 0 && !hasExplicitUrls) {
            await send({ status: 'thinking' });
            return 'No se encontraron bloques de Referencia en el documento actual.';
        }

        let targetBlocks: any[] = [];
        let rangeLabel = '';
        let nextIndex = startIndex;

        if (call.name === 'verify_reference_content_APA7') {
            if (blockIndices && blockIndices.length > 0) {
                targetBlocks = blockIndices.map(idx => blocks[idx]).filter(b => b && b.type === 'Reference');
                rangeLabel = `bloques [${blockIndices.join(', ')}]`;
            } else if (!hasExplicitUrls) {
                nextIndex = Math.min(startIndex + limit, totalReferences);
                targetBlocks = referenceBlocks.slice(startIndex, nextIndex);
                rangeLabel = `indices ${startIndex} a ${nextIndex - 1}`;
            } else {
                targetBlocks = [];
            }
        } else {
            nextIndex = Math.min(startIndex + limit, totalReferences);
            targetBlocks = referenceBlocks.slice(startIndex, nextIndex);
            rangeLabel = `índices ${startIndex} a ${nextIndex - 1}`;
        }

        let urlsToFetch = Array.from(new Set(extractRefUrls(targetBlocks)));
        if (call.name === 'verify_reference_content_APA7' && Array.isArray(call.args.urls)) {
            const explicitUrls = call.args.urls.filter(u => typeof u === 'string' && u.startsWith('http'));
            urlsToFetch = Array.from(new Set([...urlsToFetch, ...explicitUrls]));
            if (!rangeLabel) rangeLabel = `URLs explícitas proporcionadas`;
        }

        info(`[${call.name}] Procesando ${rangeLabel}. URLs encontradas: ${urlsToFetch.join(', ') || 'ninguna'}`);

        if (urlsToFetch.length === 0) {
            await send({ status: 'thinking' });
            if (call.name === 'verify_reference_content_APA7') {
                return `No se encontraron URLs o DOIs verificables en ${rangeLabel || 'el rango solicitado'}. No se validó contenido externo ni metadatos APA 7.`;
            }
            return `Paginación progresada: procesadas referencias de la ${startIndex} a la ${nextIndex - 1} de un total de ${totalReferences}. Estas referencias particulares no contenían URLs válidas.\n\n-> ACUSA ESTA INFORMACIÓN Y CONTINÚA AL SIGUIENTE LOTE EN EL PRÓXIMO TURNO. Nuevo startIndex sugerido para la siguiente iteración: ${nextIndex}.`;
        }

        if (!query) {
            await send({ status: 'thinking' });
            return 'Parámetro query requerido: indicá qué buscar en el contenido de las URLs.';
        }

        if (chain) {
            const hostnames = urlsToFetch.slice(0, 3).map(u => { try { return new URL(u).hostname; } catch { return u; } });
            const fetchStep = addStep(chain, {
                phase: 'execute',
                label: `Leyendo contenido de ${urlsToFetch.length} URL${urlsToFetch.length > 1 ? 's' : ''}`,
                detail: hostnames.join(', '),
                toolName: 'verify_reference_content_APA7',
                status: 'running',
            });
            await send({ reasoning_step: fetchStep });
        }

        const { fetchUrlText } = await import('@/lib/referenceTools');

        const results = await Promise.allSettled(
            urlsToFetch.map(async (url) => {
                // Validar URL
                let parsedUrl: URL;
                try { parsedUrl = new URL(url); } catch { return { url, error: 'URL inválida' }; }
                if (!['http:', 'https:'].includes(parsedUrl.protocol)) return { url, error: 'Protocolo no permitido' };
                const hostname = parsedUrl.hostname.toLowerCase();
                if (/^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0)/.test(hostname)) {
                    return { url, error: 'Host privado bloqueado' };
                }
                try {
                    const fetched = await fetchUrlText(url);
                    const passages = extractRelevantPassages(fetched.text, query);
                    const result: any = { url, title: fetched.title, passages, resolvedUrl: fetched.resolvedUrl };

                    // Domain mismatch detection
                    if (fetched.resolvedUrl && fetched.resolvedUrl !== url) {
                        try {
                            const stripWWW = (h: string) => h.replace(/^www\./, '');
                            const originalDomain = stripWWW(parsedUrl.hostname);
                            const resolvedDomain = stripWWW(new URL(fetched.resolvedUrl).hostname);
                            if (originalDomain !== resolvedDomain) {
                                result.domainChanged = true;
                                result.warning = `REDIRECT DETECTADO: ${originalDomain} -> ${resolvedDomain}`;
                            }
                        } catch { /* ignore URL parse failures */ }
                    }

                    // Include page metadata
                    if (fetched.metadata) {
                        result.metadata = fetched.metadata;
                    }

                    return result;
                } catch (e: any) {
                    return { url, error: e?.message ?? 'Error al acceder' };
                }
            })
        );

        await send({ status: 'thinking' });

        // Post-process results: attach claim-mismatch warnings
        for (const r of results) {
            if (r.status !== 'fulfilled') continue;
            const data = r.value;
            if ('error' in data) continue;
            const pageTitle = data.metadata?.title || data.title;
            if (!pageTitle || pageTitle === data.url) continue;

            // Try to find the reference block that contains this URL
            let refBlock = targetBlocks.find(b => {
                const urls = extractRefUrls([b]);
                return urls.includes(data.url);
            });
            // Fallback: if the URL was provided explicitly (not from a block),
            // use the first available target block as context for mismatch detection
            if (!refBlock && targetBlocks.length > 0) {
                refBlock = targetBlocks[0];
            }
            if (refBlock && typeof data.url === 'string') {
                let resolvedDomain = '';
                try { resolvedDomain = new URL(data.resolvedUrl || data.url).hostname; } catch { /* */ }
                data.mismatchWarning = detectClaimMismatch(
                    String(refBlock.text || ''),
                    pageTitle,
                    data.metadata?.siteName,
                    resolvedDomain,
                );
            }
        }

        const fulfilledResults = results.map(r => r.status === 'fulfilled' ? r.value : { url: '?', error: String((r as PromiseRejectedResult).reason) });
        const successfulFetches = fulfilledResults.filter(data => !('error' in data)).length;
        const failedFetches = fulfilledResults.length - successfulFetches;
        const warningCount = fulfilledResults.filter((data: any) => !('error' in data) && (data.warning || data.mismatchWarning)).length;

        const lines: string[] = [
            `CONTENIDO DE REFERENCIAS — búsqueda: "${query}"`,
            `URLs consultadas: ${urlsToFetch.length}`,
            `Resultado de lectura: ${successfulFetches} leída${successfulFetches === 1 ? '' : 's'}, ${failedFetches} fallida${failedFetches === 1 ? '' : 's'}, ${warningCount} con advertencia${warningCount === 1 ? '' : 's'}.`,
            'ALCANCE APA 7: esta herramienta aporta evidencia de contenido y metadatos sugeridos. No convierte por sí sola una referencia en correcta; autor, fecha, título y fuente deben coincidir con la referencia antes de corregir.',
            '',
        ];

        for (const data of fulfilledResults) {
            if ('error' in data) {
                lines.push(`❌ ${data.url}\n   Error: ${data.error}`);
            } else {
                lines.push(`✅ ${data.url}`);
                if (data.resolvedUrl && data.resolvedUrl !== data.url) {
                    lines.push(`   🔀 URL resuelta: ${data.resolvedUrl}`);
                    if (data.warning) lines.push(`   ⚠️ ${data.warning}`);
                }
                if (data.title && data.title !== data.url) lines.push(`   Título: ${data.title}`);
                if (data.metadata?.author) lines.push(`   Autor sugerido: ${data.metadata.author}`);
                if (data.metadata?.date) lines.push(`   Fecha sugerida: ${data.metadata.date}`);
                if (data.metadata?.siteName) lines.push(`   Sitio: ${data.metadata.siteName}`);
                if (data.mismatchWarning) lines.push(`   🚨 ${data.mismatchWarning}`);
                lines.push(`   Pasajes relevantes:\n${data.passages}`);
            }
            lines.push('');
        }

        const isExplicitUrlOnlyVerification = call.name === 'verify_reference_content_APA7'
            && hasExplicitUrls
            && targetBlocks.length === 0;
        if (isExplicitUrlOnlyVerification) {
            lines.push(`-> ALCANCE DE LA TAREA: verificación puntual de ${urlsToFetch.length} URL${urlsToFetch.length === 1 ? '' : 's'} explícita${urlsToFetch.length === 1 ? '' : 's'} proporcionada${urlsToFetch.length === 1 ? '' : 's'}. No es una revisión completa de la bibliografía.`);
        } else {
            lines.push(`-> PROGRESO DE LA TAREA: procesadas referencias desde la ${startIndex} a la ${nextIndex - 1} de un total de ${totalReferences}.`);
        }
        if (!isExplicitUrlOnlyVerification && nextIndex < totalReferences) {
            lines.push(`-> ACUSA ESTA INFORMACIÓN Y CONTINÚA AL SIGUIENTE LOTE EN EL PRÓXIMO TURNO. Nuevo startIndex sugerido para la siguiente iteración: ${nextIndex}.`);
        } else if (!isExplicitUrlOnlyVerification) {
            if (failedFetches > 0 || warningCount > 0) {
                lines.push(`-> BARRIDO COMPLETADO CON LIMITACIONES: se cubrió el rango disponible, pero ${failedFetches} URL/DOI fallaron y ${warningCount} tuvieron advertencias. No afirmes que todas las referencias son correctas en APA 7; reporta estos pendientes o valida con evidencia adicional.`);
            } else {
                lines.push(`-> BARRIDO COMPLETADO: se leyeron las URLs/DOIs disponibles en todas las referencias del rango solicitado. Si ya aplicaste los últimos cambios, pasa a generación libre.`);
            }
        }

        return lines.join('\n');
    }

    if (call.name === 'resolve_doi') {
        if (disableEnrichment) {
            return `No se puede resolver el DOI ${call.args.doi} porque el enriquecimiento bibliográfico externo está deshabilitado por el usuario. El agente debe usar exclusivamente la información presente en el documento o proporcionada en el chat.`;
        }
        try {
            const doi = String(call.args.doi ?? '');
            if (chain && doi) {
                const doiStep = addStep(chain, {
                    phase: 'execute',
                    label: 'Resolviendo DOI',
                    detail: doi,
                    toolName: 'resolve_doi',
                    status: 'running',
                });
                await send({ reasoning_step: doiStep });
            }
            const resolved = await resolveDoi(doi);
            const apa = resolved.raw ? buildApaFromCrossRef(resolved.raw) : '';
            return [
                `METADATOS DOI ${doi}:`,
                `Título: ${resolved.title}`,
                `Autores: ${resolved.authors}`,
                `Año: ${resolved.year}`,
                `Fuente: ${resolved.source}`,
                `DOI: ${resolved.doi ?? 'N/A'}`,
                `URL: ${resolved.url ?? 'N/A'}`,
                apa ? `\nReferencia APA 7 generada:\n${apa}` : '',
            ].filter(Boolean).join('\n');
        } catch (e) {
            warn('resolve_doi tool failed:', e);
            return `No se pudieron obtener los metadatos del DOI ${call.args.doi}.`;
        }
    }

    if (call.name === 'plan_long_form_writing') {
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
        });
        await send({ thought: `Planificando redacción extensa para ${Math.round(requestedPages)} página(s).` });
        return context;
    }

    if (call.name === 'list_document_versions') {
        const sessionId = runtimeOptions?.sessionId?.trim();
        if (!sessionId) return 'No hay sessionId activo; no se puede consultar el historial de versiones.';
        const versions = listVersions(sessionId);
        if (versions.length === 0) return 'No hay versiones guardadas para este documento todavía.';
        return [
            'VERSIONES RECIENTES DEL DOCUMENTO:',
            ...versions.map(version => `- id: ${version.id} | fecha: ${new Date(version.timestamp).toISOString()} | bloques: ${version.blockCount} | origen: ${version.messageSnippet}`),
            '',
            'INSTRUCCIÓN: si el usuario quiere recuperar contenido exacto de una versión anterior, usa read_version_blocks con el versionId adecuado.',
        ].join('\n');
    }

    if (call.name === 'read_version_blocks') {
        const sessionId = runtimeOptions?.sessionId?.trim();
        if (!sessionId) return 'No hay sessionId activo; no se puede leer el historial de versiones.';
        const versions = listVersions(sessionId);
        if (versions.length === 0) return 'No hay versiones guardadas para este documento todavía.';

        const requestedVersionId = String(call.args.versionId ?? '').trim();
        const targetVersion = requestedVersionId
            ? versions.find(version => version.id === requestedVersionId)
            : versions[0];
        if (!targetVersion) return `No existe una versión con id ${requestedVersionId}.`;

        const restoredBlocks = restoreVersion(sessionId, targetVersion.id);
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

        return [
            `BLOQUES RECUPERADOS DE LA VERSIÓN ${targetVersion.id}:`,
            `Fecha: ${new Date(targetVersion.timestamp).toISOString()}`,
            `Origen: ${targetVersion.messageSnippet}`,
            `Bloques devueltos: ${filtered.length}`,
            '',
            JSON.stringify(filtered),
            '',
            'INSTRUCCIÓN: si el usuario pidió restaurar contenido anterior, reutiliza estos bloques o su texto exacto en lugar de reconstruirlo de memoria.',
        ].join('\n');
    }

    if (call.name.startsWith('skill_')) {
        const skillName = call.name.replace('skill_', '');
        const skills = loadSkills();
        const skill = skills.find(s => s.metadata.name === skillName);
        if (skill) {
            await send({ status: 'thinking', thought: `Preparando la habilidad: ${skillName}` });
            return `CONOCIMIENTO/INSTRUCCIONES ADICIONALES PARA LA HABILIDAD "${skillName}":\n${skill.body}`;
        }
        return `Error: La habilidad "${skillName}" no está instalada.`;
    }

    if (call.name === 'search_document') {
        const query = String(call.args.query ?? '').toLowerCase().trim();
        const typeFilter = call.args.type ? String(call.args.type).trim() : null;
        const defaultRadius = !query && typeFilter === 'Reference' ? 0 : 2;
        const radius = Math.min(5, Math.max(0, Number(call.args.context_radius ?? defaultRadius)));
        const fullJson = Boolean(call.args.full_json ?? false);
        if (!query && !typeFilter) return 'Parámetros insuficientes: proporciona query o type.';
        if (!Array.isArray(blocks) || blocks.length === 0) return 'El documento no tiene bloques.';

        // Deep text extractor: busca en cualquier campo anidado del bloque
        const extractBlockText = (obj: any): string => {
            if (typeof obj === 'string') return obj;
            if (Array.isArray(obj)) return obj.map(extractBlockText).join(' ');
            if (obj && typeof obj === 'object') return Object.values(obj).map(extractBlockText).join(' ');
            return '';
        };

        // Encontrar índices que coinciden
        const matchIndices: number[] = [];
        blocks.forEach((b: any, i: number) => {
            const matchesType = !typeFilter || b.type === typeFilter;
            const matchesQuery = !query || extractBlockText(b).toLowerCase().includes(query);
            if (matchesType && matchesQuery) matchIndices.push(i);
        });

        if (matchIndices.length === 0) {
            return `No se encontraron bloques que coincidan con "${query}"${typeFilter ? ` (tipo: ${typeFilter})` : ''}.`;
        }

        // Expandir con radio de contexto (deduplicado, ordenado)
        const toShow = new Set<number>();
        matchIndices.forEach(idx => {
            for (let i = Math.max(0, idx - radius); i <= Math.min(blocks.length - 1, idx + radius); i++) {
                toShow.add(i);
            }
        });
        const sortedIndices = Array.from(toShow).sort((a, b) => a - b);

        const lines = sortedIndices.map(i => {
            const b = blocks[i];
            const isMatch = matchIndices.includes(i);
            const marker = isMatch ? '>>>' : '   ';
            // Tablas y listas siempre necesitan JSON completo para ser útiles
            const alwaysFullJson = isMatch && (b.type === 'Table' || b.type === 'ListItem');
            if ((fullJson || alwaysFullJson) && isMatch) {
                return `${marker} [${i}] ${JSON.stringify(sanitizeBlockSrcsForAI([{ ...b, _index: i }])[0])}`;
            }
            return `${marker} [${i}] ${b.type} | ${String(b.text ?? b?.metadata?.title ?? '').slice(0, 200)}`;
        });

        return `RESULTADOS search_document (${matchIndices.length} coincidencias, ${sortedIndices.length} bloques mostrados con context_radius=${radius}):\n${lines.join('\n')}\n\nCOINCIDENCIAS en índices: [${matchIndices.join(', ')}]`;
    }

    if (call.name === 'read_blocks') {
        if (!Array.isArray(blocks) || blocks.length === 0) return 'El documento no tiene bloques.';
        const from = Math.max(0, Number(call.args.from ?? 0));
        // Limitar a máx 30 bloques por llamada para evitar resultados excesivamente grandes.
        const MAX_BLOCKS_PER_READ = 30;
        const requestedTo = Number(call.args.to ?? from + 29);
        const to = Math.min(blocks.length - 1, requestedTo, from + MAX_BLOCKS_PER_READ - 1);
        if (from > to) return `Rango inválido: from=${from} > to=${to}.`;

        const slice = sanitizeBlockSrcsForAI(
            blocks.slice(from, to + 1).map((b: any, i: number) => ({ ...b, _index: from + i }))
        );
        // JSON compacto (sin pretty-print) para ahorrar ~35% de espacio.
        const truncationNote = (requestedTo > to && requestedTo <= blocks.length - 1)
            ? ` ⚠️ TRUNCADO: pediste hasta ${requestedTo}, pero el límite es 30 bloques por llamada. Llama read_blocks de nuevo con from=${to + 1} to=${Math.min(requestedTo, to + MAX_BLOCKS_PER_READ)} para continuar.`
            : '';
        return `BLOQUES [${from}–${to}] (${slice.length} bloques)${truncationNote}:\n${JSON.stringify(slice)}`;
    }

    if (call.name === 'web_fetch') {
        const rawUrl = String(call.args.url ?? '').trim();
        if (!rawUrl) return 'Parámetro url requerido.';
        // SSRF: solo http/https y bloquear IPs privadas / loopback
        let parsedUrl: URL;
        try {
            parsedUrl = new URL(rawUrl);
        } catch {
            return `URL inválida: ${rawUrl}`;
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            return `Protocolo no permitido: ${parsedUrl.protocol}. Solo http y https.`;
        }
        const hostname = parsedUrl.hostname.toLowerCase();
        const isPrivate = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0)/.test(hostname);
        if (isPrivate) return `Acceso a host privado bloqueado: ${hostname}`;

        await send({ status: 'searching' });
        try {
            const { fetchUrlText } = await import('@/lib/referenceTools');
            const fetched = await fetchUrlText(rawUrl);
            await send({ status: 'thinking' });
            if (!fetched.text.trim()) return `No se pudo extraer texto de ${rawUrl}.`;
            const excerpt = fetched.text.replace(/\s+/g, ' ').trim().slice(0, 6000);
            const metadataLines = [
                fetched.resolvedUrl && fetched.resolvedUrl !== rawUrl ? `URL resuelta: ${fetched.resolvedUrl}` : '',
                fetched.metadata?.author ? `Autor sugerido por metadatos: ${fetched.metadata.author}` : '',
                fetched.metadata?.date ? `Fecha sugerida por metadatos: ${fetched.metadata.date}` : '',
                fetched.metadata?.siteName ? `Sitio: ${fetched.metadata.siteName}` : '',
            ].filter(Boolean);
            return [
                `CONTENIDO DE ${rawUrl}:`,
                fetched.title ? `Título: ${fetched.title}` : '',
                ...metadataLines,
                metadataLines.length > 0 ? 'Nota APA 7: usa estos metadatos solo si coinciden con el contenido; no inventes autor, fecha ni titulo si no aparecen con claridad.' : '',
                '',
                excerpt,
                excerpt.length >= 6000 ? '\n[...contenido truncado a 6000 caracteres]' : '',
            ].filter(s => s !== null && s !== undefined).join('\n');
        } catch (e) {
            await send({ status: 'thinking' });
            warn('web_fetch tool failed:', e);
            return `No se pudo recuperar el contenido de ${rawUrl}.`;
        }
    }

    if (call.name === 'ask_clarification') {
        const question = String(call.args.question ?? '').trim();
        if (!question) return '';
        const options: string[] = Array.isArray(call.args.options) ? call.args.options.map(String) : [];
        const optionsStr = options.length > 0
            ? '\nOpciones sugeridas:\n' + options.map((o, i) => `${i + 1}. ${o}`).join('\n')
            : '';
        // This pseudo-tool injects the question into the prompt so the main editor surfaces it as a clarification
        return [
            'ACLARACIÓN NECESARIA ANTES DE CONTINUAR:',
            question,
            optionsStr,
            '',
            'INSTRUCCIÓN: Presenta esta pregunta al usuario de forma clara y directa. No intentes responder ni editar el documento hasta recibir su respuesta. Devuelve ops: [] en tu respuesta JSON.',
        ].filter(Boolean).join('\n');
    }

    if (call.name === 'get_document_stats') {
        if (!Array.isArray(blocks) || blocks.length === 0) {
            return 'El documento está vacío (sin bloques).';
        }
        // Conteo por tipo
        const typeCounts = new Map<string, number>();
        let estimatedWords = 0;
        const headings: string[] = [];
        for (const b of blocks) {
            const type = String(b.type ?? 'unknown');
            typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
            // Contar palabras aproximadas en campos de texto
            const text = String(b.text ?? b?.metadata?.title ?? '');
            if (text) estimatedWords += text.split(/\s+/).filter(Boolean).length;
            if (['Heading1', 'Heading2', 'Heading3'].includes(type) && text) {
                headings.push(`${type}: ${text.slice(0, 80)}`);
            }
        }
        const referenceCount = typeCounts.get('Reference') ?? 0;
        const paragraphCount = typeCounts.get('Paragraph') ?? 0;
        // Estimación de páginas: ~250 palabras/página académica
        const estimatedPages = Math.max(1, Math.round(estimatedWords / 250));
        const typeBreakdown = [...typeCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([type, count]) => `  ${type}: ${count}`)
            .join('\n');
        return [
            `ESTADÍSTICAS DEL DOCUMENTO:`,
            `Total de bloques: ${blocks.length}`,
            `Palabras estimadas: ~${estimatedWords}`,
            `Páginas estimadas: ~${estimatedPages}`,
            `Párrafos: ${paragraphCount}`,
            `Referencias: ${referenceCount}`,
            ``,
            `Distribución por tipo:\n${typeBreakdown}`,
            headings.length > 0 ? `\nSecciones (headings):\n${headings.map(h => `  ${h}`).join('\n')}` : '',
        ].filter(Boolean).join('\n');
    }

    if (call.name === 'add_comments') {
        const scope = String(call.args?.scope ?? 'general');
        return `Listo para agregar comentarios de revisión (scope: ${scope}). Incluye los comentarios en el campo new_comments[] del JSON de respuesta. Cada comentario debe tener: text (texto del comentario), blockIndices (array con los índices de los bloques a los que aplica), selection (fragmento representativo del bloque, o cadena vacía si aplica al bloque completo). Sé específico y útil en cada comentario.`;
    }

    if (call.name === 'edit_comments') {
        const ids = Array.isArray(call.args?.ids) ? call.args.ids : [];
        if (ids.length === 0) return 'Error: Debes proporcionar al menos un ID de comentario para editar.';
        return `Listo para editar los comentarios con IDs: [${ids.join(', ')}]. Incluye los nuevos textos en el campo edited_comments[] del JSON de respuesta. Formato por cada item: {"id":"ID","text":"Nuevo texto"}.`;
    }

    if (call.name === 'edit_chart') {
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
            `\nINSTRUCCIÓN DE EDICIÓN:`,
            `1. Analiza los datos (data), el tipo de gráfico (chart_type) y el estilo (estilo, colores, etc.) de esta especificación.`,
            `2. Realiza los cambios solicitados por el usuario sobre estos datos.`,
            `3. Genera un NUEVO bloque de tipo "chart-request" con el "spec" actualizado.`,
            `4. Emite una operación "modify" en el campo ops[] que sustituya el bloque en el índice ${index} por este nuevo "chart-request".`,
            `5. El sistema detectará el cambio y regenerará la gráfica automáticamente.`,
        ].join('\n');
    }

    if (call.name === 'edit_document') {
        const rawOps = call.args?.ops;
        if (!Array.isArray(rawOps) || rawOps.length === 0) {
            return 'Error: edit_document requiere un arreglo ops con al menos una operación ejecutable.';
        }
        return `Se recibió un lote de ${rawOps.length} operaciones. Este resultado es confirmatorio, la aplicación a la RAM de tu sesión ocurre de inmediato dentro del loop principal.`;
    }

    if (call.name === 'fix_merged_words') {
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
            const fixResult = await fixMergedWordsWithCopilot({
                blocks: targetBlocks,
                providerConfig: {
                    type: 'github-copilot',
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
                `━━━ HERRAMIENTA: fix_merged_words ━━━`,
                `Resultado: ${appliedCount > 0 ? `${appliedCount} bloque(s) corregido(s) con ${changesSummary.length} palabra(s) separada(s)` : 'No se detectaron palabras pegadas en los bloques indicados.'}`,
                changesSummary.length > 0 ? `Cambios:\n${changesSummary.map(c => `  - ${c}`).join('\n')}` : '',
                fixResult.explanation ? `Explicación: ${fixResult.explanation}` : '',
                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
            ].filter(Boolean).join('\n');
        } catch (err: any) {
            warn(`[executeTool] fix_merged_words error: ${err?.message ?? String(err)}`);
            return `Error al corregir palabras pegadas: ${err?.message ?? String(err)}`;
        }
    }

    warn(`executeTool: herramienta desconocida "${call.name}"`);
    return `Error: herramienta desconocida "${call.name}".`;
}

/** Re-export de executeTool para tests unitarios. No usar en producción. */
export { executeTool as executeToolForTest };

// ── Verificación sincrónica de bloques generados ──────────────────────────────

const VALID_APA_BLOCK_TYPES = new Set([
    'TitlePage', 'Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5',
    'Paragraph', 'Abstract', 'BlockQuote', 'Table', 'Figure', 'Reference', 'ListItem',
    'HeaderImage',   // imagen en encabezado de todas las páginas
    'chart-request', // bloque transitorio: el frontend lo convierte en Figure vía /api/generate-chart
]);

function verifyGeneratedBlocks(
    originalBlocks: any[],
    finalBlocks: any[],
    editScope: EditScope,
    ops: any[] | null,
    options?: {
        attachedImageCount?: number;
        evidenceText?: string;
    },
): { passed: boolean; checks: { name: string; result: 'ok' | 'warning' | 'fail'; detail: string }[]; corrections: string[] } {
    const checks: { name: string; result: 'ok' | 'warning' | 'fail'; detail: string }[] = [];
    const corrections: string[] = [];

    // 1. Sanidad de conteo de bloques
    if (originalBlocks.length > 0 && editScope === 'full' && finalBlocks.length < originalBlocks.length * 0.5) {
        checks.push({ name: 'Conteo de bloques', result: 'warning', detail: `Se generaron ${finalBlocks.length} bloques vs ${originalBlocks.length} originales (posible pérdida)` });
    } else {
        checks.push({ name: 'Conteo de bloques', result: 'ok', detail: `${finalBlocks.length} bloques generados` });
    }

    // 2. Integridad de sección References
    if (editScope === 'references') {
        const refCount = finalBlocks.filter((b: any) => b.type === 'Reference').length;
        if (refCount === 0) {
            checks.push({ name: 'Sección References', result: 'fail', detail: 'No se encontraron bloques Reference en la sección de referencias' });
        } else {
            checks.push({ name: 'Sección References', result: 'ok', detail: `${refCount} referencias en la lista` });
        }
    }

    // 3. Tipos de bloque APA válidos
    const invalidBlocks = finalBlocks.filter((b: any) => b.type && !VALID_APA_BLOCK_TYPES.has(b.type));
    if (invalidBlocks.length > 0) {
        checks.push({ name: 'Tipos de bloque', result: 'warning', detail: `Tipos no reconocidos: ${invalidBlocks.map((b: any) => b.type).join(', ')}` });
    } else {
        checks.push({ name: 'Tipos de bloque', result: 'ok', detail: 'Todos los tipos son APA válidos' });
    }

    // 4. Bloques sin tipo
    const nullTypeBlocks = finalBlocks.filter((b: any) => !b.type);
    if (nullTypeBlocks.length > 0) {
        checks.push({ name: 'Bloques sin tipo', result: 'warning', detail: `${nullTypeBlocks.length} bloque(s) sin type` });
        corrections.push(`${nullTypeBlocks.length} bloque(s) sin tipo requieren revisión`);
    }

    // 5. Índices de ops dentro de rango
    if (ops && ops.length > 0 && originalBlocks.length > 0) {
        const outOfRange = ops.filter((op: any) => {
            if (typeof op.index === 'number' && (op.op === 'modify' || op.op === 'delete')) {
                return op.index >= originalBlocks.length || op.index < 0;
            }
            return false;
        });
        if (outOfRange.length > 0) {
            checks.push({ name: 'Índices de operaciones', result: 'warning', detail: `${outOfRange.length} op(s) con índice fuera de rango` });
        } else {
            checks.push({ name: 'Índices de operaciones', result: 'ok', detail: 'Todos los índices dentro de rango' });
        }
    }

    const attachedImageCount = Math.max(0, Number(options?.attachedImageCount ?? 0));
    if (attachedImageCount > 0) {
        const resolvedImageBlocks = finalBlocks.filter((block: any) =>
            (block?.type === 'Figure' || block?.type === 'HeaderImage')
            && typeof block?.metadata?.src === 'string'
            && block.metadata.src.startsWith('data:')
        );
        if (resolvedImageBlocks.length === 0) {
            checks.push({
                name: 'Imagen adjunta',
                result: 'warning',
                detail: 'No se encontró Figure/HeaderImage con imagen adjunta resuelta',
            });
        } else {
            checks.push({
                name: 'Imagen adjunta',
                result: 'ok',
                detail: `${resolvedImageBlocks.length} bloque(s) de imagen con src resuelto`,
            });
        }
    }

    const originalReferenceCount = originalBlocks.filter((block: any) => block?.type === 'Reference').length;
    const finalReferenceCount = finalBlocks.filter((block: any) => block?.type === 'Reference').length;
    if (finalReferenceCount > originalReferenceCount) {
        const evidenceText = String(options?.evidenceText ?? '').trim();
        if (evidenceText.length === 0) {
            checks.push({
                name: 'Referencias nuevas',
                result: 'warning',
                detail: `${finalReferenceCount - originalReferenceCount} referencia(s) nueva(s) sin evidencia externa registrada`,
            });
        } else {
            checks.push({
                name: 'Referencias nuevas',
                result: 'ok',
                detail: `${finalReferenceCount - originalReferenceCount} referencia(s) nueva(s) con contexto de evidencia`,
            });
        }
    }

    const passed = checks.every(c => c.result === 'ok');
    return { passed, checks, corrections };
}

export const verifyGeneratedBlocksForTest = verifyGeneratedBlocks;

// ── Single-LLM Edit Loop ────────────────────────────────────────────────────────
// Reemplaza el antiguo planner + reconcile + tool loop + generation loop.
// Un solo LLM decide qué herramientas llamar y cuándo generar la respuesta final.

export interface RunEditLoopResult {
    text: string;
    blocks: any[];
    toolCalls: ToolCall[];
    loopCount: number;
    exitReason: string;
    blocksModifiedByTools: boolean;
    toolWarnings: string[];
}

export interface RunEditLoopParams {
    systemPrompt: string;
    messages: LLMMessage[];
    tools: ToolDeclaration[];
    llmProvider: LLMProvider;
    llmOptions: LLMStreamOptions;
    blocks: any[];
    maxLoops: number;
    send: (data: object) => Promise<void>;
    executeTool: (call: ToolCall) => Promise<string>;
    /** 'native' = API function calling (Gemini, Copilot, DeepSeek). 'text' = <|tool_call|> markers (Ollama, ZAI, ClaudeCode, etc.) */
    mode?: 'native' | 'text';
    /** Solo revisión/auditoría: permitir inspección y cerrar con informe, sin exigir edición. */
    reviewOnly?: boolean;
    /** Modo plan: investigar y proponer una edicion aprobable sin aplicarla. */
    planOnly?: boolean;
}

export function shouldRetryPlainTextNoEdit(params: {
    reviewOnly: boolean;
    hasBlocks: boolean;
    blocksModifiedByTools: boolean;
    text: string;
    loopCount: number;
    loopLimit: number;
}): boolean {
    return !params.reviewOnly
        && params.hasBlocks
        && params.text.trim().length > 0
        && !params.text.includes('---JSON---')
        && params.loopCount < params.loopLimit - 1;
}

export function foldSeparatorText(text: string): { folded: string; indexMap: number[] } {
    let folded = '';
    const indexMap: number[] = [];
    for (let index = 0; index < text.length; index++) {
        const expanded = text[index]!.normalize('NFD');
        for (const char of expanded) {
            const code = char.charCodeAt(0);
            if (code >= 0x0300 && code <= 0x036f) continue;
            folded += char.toUpperCase();
            indexMap.push(index);
        }
    }
    return { folded, indexMap };
}

export function findSeparatorSpan(text: string, separator: string): { start: number; end: number } | null {
    const source = foldSeparatorText(text);
    const target = foldSeparatorText(separator).folded;
    const foldedStart = source.folded.indexOf(target);
    if (foldedStart === -1) return null;

    const foldedEnd = foldedStart + target.length - 1;
    const start = source.indexMap[foldedStart];
    const endLastChar = source.indexMap[foldedEnd];
    if (start === undefined || endLastChar === undefined) return null;
    return { start, end: endLastChar + 1 };
}

// ── Text-mode helpers ──────────────────────────────────────────────────────────

// ── Tool-call markers: canonical + LLM-generated variants ────────────────────────
// LLMs (especially DeepSeek) produce marker variants:
//   Opening:  <|tool_call|> (canonical), <|tool_call> (dropped trailing |)
//   Closing:  <|/tool_call|> (canonical), </|tool_call|> (swapped |/), <|/tool_call> (dropped |)
// We search for any variant and accept whichever the LLM emitted.

const TOOL_CALL_OPEN_VARIANTS = ['<|tool_call|>', '<|tool_call>'];
const TOOL_CALL_CLOSE_VARIANTS = ['<|/tool_call|>', '</|tool_call|>', '<|/tool_call>', '</|tool_call>'];
const TOOL_RESULT_OPEN_VARIANTS = ['<|tool_result|>', '<|tool_result>'];
const TOOL_RESULT_CLOSE_VARIANTS = ['<|/tool_result|>', '</|tool_result|>', '<|/tool_result>', '</|tool_result>'];

// Canonical markers (used for constructing messages, not parsing)
const TOOL_CALL_MARKER = '<|tool_call|>';
const TOOL_CALL_END = '<|/tool_call|>';
const TOOL_RESULT_MARKER = '<|tool_result|>';
const TOOL_RESULT_END = '<|/tool_result|>';

/** Find the earliest occurrence of any variant in `variants` within `buffer` starting at `searchFrom`.
 *  Returns { index, len } or null. When multiple variants match at the same position, picks the longest. */
function findEarliest(buffer: string, variants: string[], searchFrom: number): { index: number; len: number } | null {
    let bestIdx = -1;
    let bestLen = 0;
    for (const v of variants) {
        const idx = buffer.indexOf(v, searchFrom);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx || (idx === bestIdx && v.length > bestLen))) {
            bestIdx = idx;
            bestLen = v.length;
        }
    }
    return bestIdx === -1 ? null : { index: bestIdx, len: bestLen };
}

function buildTextToolDescriptions(tools: ToolDeclaration[]): string {
    if (!tools.length) return '';
    const lines = tools.map(t => {
        const params = t.parameters?.properties
            ? Object.entries(t.parameters.properties as Record<string, any>)
                .map(([key, schema]: [string, any]) => {
                    const required = Array.isArray(t.parameters?.required) && t.parameters.required.includes(key)
                        ? 'obligatorio' : 'opcional';
                    const type = schema.type ?? 'string';
                    const desc = schema.description ? ` — ${schema.description}` : '';
                    return `  - \`${key}\` (${type}, ${required})${desc}`;
                }).join('\n')
            : '  (sin parámetros)';
        return `### ${t.name}\n${t.description ?? 'Sin descripción'}\n\nParámetros:\n${params}`;
    });
    return [
        '',
        '────────────────────────────────────────────',
        'HERRAMIENTAS DISPONIBLES',
        '────────────────────────────────────────────',
        '',
        'Para llamar una herramienta, responde EXACTAMENTE con este formato:',
        '',
        `${TOOL_CALL_MARKER}{"name":"herramienta","args":{"arg1":"valor1"}}${TOOL_CALL_END}`,
        '',
        'El sistema responderá con el resultado en este formato:',
        '',
        `${TOOL_RESULT_MARKER}`,
        `name: nombre_herramienta`,
        `status: ok | error`,
        `chars: N`,
        `───`,
        `<contenido del resultado>`,
        `───`,
        `${TOOL_RESULT_END}`,
        '',
        '## Cómo elegir las herramientas',
        'Interpreta la intención del usuario y usa solo las herramientas necesarias:',
        '- ¿El usuario pide corregir citas intratextuales? → correct_in_text_citations (la herramienta analiza TODO el documento)',
        '- ¿El usuario pide corregir referencias bibliográficas? → correct_references (la herramienta analiza TODO el documento)',
        '- ¿El texto tiene palabras pegadas ("enel", "dela")? → fix_merged_words (la herramienta analiza TODO el documento)',
        '- ¿Necesitas información actualizada sobre normas APA? → web_search',
        '- ¿Necesitas leer/verificar el contenido externo real de una referencia concreta? → verify_reference_content_APA7',
        '- ¿Necesitas revisar por lotes el contenido externo real de muchas referencias? → fetch_batch_references',
        '- ¿El usuario dijo "cada referencia", "todas las referencias" o "busca en internet cada referencia"? → usa fetch_batch_references por lotes o verify_reference_content_APA7 sobre todos los blockIndices; si no cubres todo, declara cobertura parcial.',
        '- ¿El usuario pide ubicar citas de referencias en el cuerpo? → identifica autor/año y busca cada patrón con grep_search o search_document antes del informe final.',
        '- ¿El usuario pide cambiar fuentes por otras en español y actualizar citas? → busca pocas candidatas por fuente, selecciona las mejores y usa edit_document; no repitas web_search indefinidamente.',
        '- ¿Necesitas leer el contenido real de un bloque? → read_blocks',
        '- ¿Necesitas encontrar un patrón específico? → grep_search o search_document',
        '- ¿Necesitas aplicar un cambio puntual en texto EXACTO que ya leíste? → edit_document (el oldText debe ser LITERAL del documento)',
        '- ¿Necesitas ordenar alfabéticamente la bibliografía/referencias? → edit_document con una sola op: {"op":"sort_references"}. No borres ni reconstruyas referencias.',
        '- ¿Necesitas mover, borrar o insertar una sección completa? → edit_document con move_section/delete_section/insert_before_section/insert_after_section usando el texto exacto del heading.',
        '- ¿Necesitas solo eliminar espacios tras coma decimal en cifras? → usa edit_document con op:"normalize_decimal_commas" e indices opcionales; NO uses patch_text literal para ese caso.',
        'No uses herramientas que no sean necesarias para la tarea del usuario.',
        '',
        'IMPORTANTE: correct_in_text_citations, correct_references y fix_merged_words analizan el documento ESTRUCTURALMENTE. Úsalas para correcciones masivas. NO uses edit_document con patch_text para corregir citas o referencias — el patch_text requiere una frase LITERAL exacta del documento y fallará si no coincide carácter por carácter.',
        '',
        '## Reglas',
        '1. **Lee antes de editar**: No edites un bloque sin haber leído su contenido real.',
        '2. **Una herramienta por marcador**: Cada <|tool_call|> debe contener una sola herramienta.',
        '3. **Sin texto alrededor**: Cuando llames herramientas, solo los marcadores, sin texto adicional.',
        '4. **Paraleliza**: Encadena varios <|tool_call|> consecutivos para herramientas independientes.',
        '5. **Itera si es necesario**: Si un resultado no es lo que esperabas, refina y vuelve a intentar.',
        '6. **No inventes**: Si un tool_result tiene error, no improvises. Reporta el error o reintenta.',
        '7. **Genera al final**: Solo escribe ---JSON--- y ---EXPLICACIÓN--- cuando hayas terminado.',
        '8. **No uses tablas con pipes (|)**: Para datos tabulares usa listas con **negritas**.',
        '9. **Correcciones masivas → herramienta especializada**: Para citas, referencias o palabras pegadas, USA las herramientas que analizan todo el documento. No generes ops manuales con patch_text para estos casos.',
        '10. **Honestidad de evidencia**: search_document, grep_search y read_blocks solo leen el documento cargado. No afirmes que leíste internet, PDFs, metadatos remotos ni el contenido real de fuentes externas salvo que hayas usado verify_reference_content_APA7, fetch_batch_references, web_fetch o web_search con resultados suficientes.',
        '11. **Idiomas en fuentes externas**: Si el usuario pregunta por chino, ruso, cirílico, hanzi u otro idioma dentro de las fuentes originales, debes usar verify_reference_content_APA7 o fetch_batch_references. Si solo revisaste la bibliografía visible, dilo como limitación.',
        '12. **Cobertura total**: Si el usuario pidió revisar cada/todas las referencias, no presentes una verificación como total si solo verificaste candidatas. Indica el alcance exacto o sigue usando lotes hasta cubrirlas.',
        '13. **Reporte granular**: Para referencias extranjeras citadas, cada referencia debe incluir referencia completa, idioma, verificación externa, y cada cita con índice de bloque y fragmento literal. Prohibido cerrar solo con conteos o resumen narrativo.',
        '14. **Reemplazo de fuentes**: Tras 1-2 búsquedas razonables por fuente, deja de investigar y aplica edit_document con las sustituciones seguras. Si no hay reemplazo suficiente, deja pendiente explícito. No agotes el bucle buscando equivalentes perfectos.',
        '15. **Salida limpia**: No incluyas frases de proceso, promesas de acciones futuras ni menciones de rondas o herramientas en el informe final.',
        '',
        '────────────────────────────────────────────',
        ...lines,
        '',
    ].join('\n');
}

/**
 * Repara tablas markdown malformadas que los LLM generan frecuentemente.
 *
 * Problemas que corrige:
 * 1. Filas inline separadas por "||" → split en líneas independientes
 * 2. Columnas inconsistentes (header con N columnas, data con != N) → rellena celdas vacías
 * 3. Falta de línea en blanco antes de la tabla → la inserta
 * 4. Filas separadoras sin pipe inicial → lo añade
 *
 * Si la tabla está demasiado rota para repararla, la convierte a formato de lista
 * con **negritas** que sí se renderiza bien.
 */
function fixMarkdownTablesInText(text: string): string {
    if (!text.includes('|')) return text;

    const lines = text.split('\n');
    const output: string[] = [];

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const line = rawLine.trimEnd();
        const trimmed = line.trim();
        const pipeCount = (line.match(/\|/g) || []).length;

        if (pipeCount >= 3 && line.includes('||')) {
            // ── Caso principal: filas inline separadas por || ──
            // Asegurar línea en blanco antes de la tabla
            if (output.length > 0 && output[output.length - 1].trim() !== '') {
                output.push('');
            }

            const rows = line.split('||');
            const parsedRows: string[][] = [];

            for (let row of rows) {
                row = row.trim();
                if (!row) continue;
                if (!row.startsWith('|')) row = '| ' + row;
                if (!row.endsWith('|')) row = row + ' |';
                // Extraer celdas
                const cells = row
                    .replace(/^\|/, '')
                    .replace(/\|$/, '')
                    .split('|')
                    .map(c => c.trim());
                parsedRows.push(cells);
            }

            // Normalizar columnas: encontrar el máximo número de columnas
            const maxCols = Math.max(...parsedRows.map(r => r.length), 1);
            const normalizedRows = parsedRows.map(cells => {
                while (cells.length < maxCols) cells.push('');
                return cells;
            });

            // Detectar fila separadora (cada celda coincide con :?-{3,}:?)
            const sepRegex = /^:?-{3,}:?$/;
            const sepIndex = normalizedRows.findIndex(row =>
                row.every(cell => sepRegex.test(cell) || cell === '')
            );

            // Si no hay fila separadora, insertar una después de la primera fila (header)
            if (sepIndex === -1 && normalizedRows.length >= 1) {
                const sepRow = Array(maxCols).fill('---');
                normalizedRows.splice(1, 0, sepRow);
            }

            // Emitir filas normalizadas
            for (const cells of normalizedRows) {
                output.push('| ' + cells.join(' | ') + ' |');
            }

            // Asegurar línea en blanco después de la tabla
            output.push('');
        } else if (isBrokenMarkdownTableStart(trimmed)) {
            const block: string[] = [];
            while (i < lines.length) {
                const current = lines[i].trim();
                const isBlank = current === '';
                const isTableLine = current.includes('|') || /^[|:\-\s]+$/.test(current);
                if (!isBlank && !isTableLine) break;
                block.push(lines[i]);
                i++;
            }
            i--;

            const repaired = repairBrokenMarkdownTableBlock(block);
            if (repaired) {
                if (output.length > 0 && output[output.length - 1].trim() !== '') {
                    output.push('');
                }
                output.push(repaired);
                output.push('');
            } else {
                output.push(...block.map(row => row.trimEnd()).filter(row => row.trim() !== '|'));
            }
        } else if (pipeCount >= 2) {
            // ── Línea con pipes pero sin || — podría ser una fila de tabla normal ──
            output.push(line);
        } else {
            output.push(line);
        }
    }

    return output.join('\n');
}

function isBrokenMarkdownTableStart(line: string): boolean {
    if (!line) return false;
    if (line === '|') return true;
    if (line.startsWith('|') && line.includes('|')) return true;
    return /^[|:\-\s]+$/.test(line);
}

function repairBrokenMarkdownTableBlock(block: string[]): string | null {
    const rows = block
        .map(row => row.trim())
        .filter(row => row !== '' && row !== '|');

    const pipeRows = rows.filter(row => row.includes('|'));
    if (pipeRows.length < 2) return null;

    const separatorIndex = rows.findIndex(isMarkdownTableSeparatorRow);
    if (separatorIndex <= 0) return null;

    const separatorCells = countMarkdownTableCells(rows[separatorIndex]);
    const headerCells = countMarkdownTableCells(rows[separatorIndex - 1]);
    const firstDataRow = rows.slice(separatorIndex + 1).find(row => row.includes('|'));
    const firstDataCell = firstDataRow
        ?.replace(/^\|/, '')
        .split('|')[0]
        ?.trim();

    const normalizedRows = rows
        .filter((row, rowIndex) => rowIndex <= separatorIndex || !isMarkdownTableSeparatorRow(row))
        .map(row => {
            const trimmed = row.trim();
            if (isMarkdownTableSeparatorRow(trimmed)) {
                return `| ${Array.from({ length: countMarkdownTableCells(trimmed) }, () => '---').join(' | ')} |`;
            }
            const withLeadingPipe = trimmed.startsWith('|') ? trimmed : `| ${trimmed}`;
            return withLeadingPipe.endsWith('|') ? withLeadingPipe : `${withLeadingPipe} |`;
        });

    if (
        separatorCells === headerCells + 1 &&
        firstDataCell &&
        /^\d+\.?$/.test(firstDataCell)
    ) {
        normalizedRows[separatorIndex - 1] = normalizedRows[separatorIndex - 1].replace(/^\|/, '| N.º |');
    }

    return normalizedRows.join('\n');
}

function countMarkdownTableCells(line: string): number {
    return splitMarkdownTableCells(line).length;
}

function splitMarkdownTableCells(line: string): string[] {
    return line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(cell => cell.trim())
        .filter(Boolean);
}

function isMarkdownTableSeparatorRow(line: string): boolean {
    const cells = splitMarkdownTableCells(line);
    return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

/**
 * Escanea el buffer de texto en busca de marcadores <|tool_call|> completos
 * usando indexOf (robusto, sin regex para evitar edge cases de encoding).
 * Retorna los tool calls parseados y el buffer restante (sin procesar).
 * Los marcadores parciales se mantienen en el buffer restante.
 */
function parseTextToolCalls(buffer: string): { calls: ToolCall[]; remaining: string } {
    const calls: ToolCall[] = [];
    let searchFrom = 0;
    const allMarkerRanges: Array<{ start: number; end: number }> = [];

    while (true) {
        // Find the next opening marker (any variant)
        const openMatch = findEarliest(buffer, TOOL_CALL_OPEN_VARIANTS, searchFrom);
        if (!openMatch) break;
        const start = openMatch.index;
        const jsonStart = start + openMatch.len;

        // Find the CLOSEST closing marker after the opening (any variant)
        const closeMatch = findEarliest(buffer, TOOL_CALL_CLOSE_VARIANTS, jsonStart);
        if (!closeMatch) break; // Unclosed marker — stop

        const markerEnd = closeMatch.index + closeMatch.len;

        // Record marker range (even unparseable ones get stripped from remaining)
        allMarkerRanges.push({ start, end: markerEnd });

        // Extract JSON between opening and closing markers
        const rawContent = buffer.slice(jsonStart, closeMatch.index).trim();
        const braceStart = rawContent.indexOf('{');
        const braceEnd = rawContent.lastIndexOf('}');
        if (braceStart !== -1 && braceEnd !== -1 && braceEnd > braceStart) {
            const jsonStr = rawContent.slice(braceStart, braceEnd + 1);
            let parsed: any;
            try { parsed = JSON.parse(jsonStr); } catch {
                try { parsed = JSON.parse(jsonrepair(jsonStr)); } catch {
                    info(`[single-loop] parseTextToolCalls: skipping unparseable JSON: ${jsonStr.slice(0, 120)}`);
                }
            }
            if (parsed && typeof parsed.name === 'string') {
                calls.push({
                    name: parsed.name,
                    args: (parsed.args ?? parsed.arguments ?? {}) as Record<string, unknown>,
                });
            }
        }

        searchFrom = markerEnd;
    }

    // Strip ALL matched marker ranges from remaining text
    let remaining = buffer;
    if (allMarkerRanges.length > 0) {
        const parts: string[] = [];
        let cursor = 0;
        for (const range of allMarkerRanges) {
            if (range.start > cursor) parts.push(buffer.slice(cursor, range.start));
            cursor = range.end;
        }
        if (cursor < buffer.length) parts.push(buffer.slice(cursor));
        remaining = parts.join('');
    }

    return { calls, remaining };
}

// ── Main loop ──────────────────────────────────────────────────────────────────

export async function runEditLoop(params: RunEditLoopParams): Promise<RunEditLoopResult> {
    const {
        systemPrompt,
        messages,
        tools,
        llmProvider,
        llmOptions,
        blocks,
        maxLoops,
        send: rawSend,
        executeTool,
        mode = 'native',
        reviewOnly = false,
    } = params;

    const send = async (data: object) => {
        try {
            await Promise.resolve(rawSend(data));
        } catch {
            // Progress streaming is best-effort; provider/tool loops must keep running.
        }
    };

    const isTextMode = mode === 'text';

    // In text mode, append tool descriptions to system prompt
    const effectiveSystem = isTextMode
        ? systemPrompt + buildTextToolDescriptions(tools)
        : systemPrompt;

    let loopCount = 0;
    const allToolCalls: ToolCall[] = [];
    let exitReason = 'max_loops';
    let textBuffer = '';
    let rawBuffer = ''; // Only used in text mode for marker scanning
    let consecutiveInspectionRounds = 0;
    let consecutiveResearchRoundsWithoutEdit = 0;
    let researchToolsLocked = false;
    let usedSpecializedCorrection = false;
    let blocksModifiedByTools = false;
    let forceFinalNoTools = false;
    const softLoopLimit = maxLoops;
    const hardLoopLimit = Math.max(maxLoops, 80);
    let loopLimit = hardLoopLimit;
    let softLimitNoticeSent = false;
    let finalizationReserved = false;
    const toolWarnings: string[] = [];
    let warningRepairAttempts = 0;
    const MAX_WARNING_REPAIR_ATTEMPTS = 2;
    let emptyResponseRetries = 0;
    const MAX_EMPTY_RESPONSE_RETRIES = 2;
    const readBlockCoverage = new Set<number>();
    const inspectionToolNames = new Set(['read_blocks', 'search_document', 'grep_search', 'get_document_stats']);
    // Active research tools gather NEW information — they don't count as passive inspection
    const researchToolNames = new Set(['web_search', 'web_fetch', 'check_link_connectivity', 'resolve_doi', 'fetch_batch_references', 'verify_reference_content_APA7']);
    const correctionToolNames = new Set(['correct_in_text_citations', 'correct_references', 'fix_merged_words', 'enforce_parenthetical_citations']);
    const auditToolNames = new Set(['audit_in_text_citations', 'find_unused_references']);
    const specializedToolNames = new Set([...correctionToolNames, ...auditToolNames]);
    const resultLooksLikeWarning = (callName: string, result: string) => {
        if (callName !== 'edit_document') return false;
        return /EDICI[ÓO]N PARCIAL|Advertencias:|Op .*omitida|rechazada|no se pudo aplicar/i.test(result);
    };
    const resultLooksModified = (callName: string, result: string) => {
        if (resultLooksLikeToolError(result)) return false;
        if (callName === 'edit_document') {
            const match = result.match(/(\d+)\s*\/\s*(\d+)\s+operaciones ejecutadas/i);
            return match ? Number(match[1]) > 0 : true;
        }
        if (callName === 'enforce_parenthetical_citations') {
            return !/ya estaban|sin cambios/i.test(result);
        }
        if (correctionToolNames.has(callName)) {
            return !/sin cambios|no se detectaron|ya estaban/i.test(result);
        }
        return false;
    };
    // Acumula resultados de herramientas de corrección para el resumen final dinámico
    const toolResultLog: { name: string; summary: string }[] = [];
    let capturedUsageInfo: { model: string; usage: GeminiUsageMetadata } | null = null;
    const accumulateUsage = (model: string, rawUsage: any) => {
        const promptTokenCount = Number(rawUsage?.promptTokenCount ?? rawUsage?.input_tokens ?? rawUsage?.prompt_tokens ?? 0);
        const candidatesTokenCount = Number(rawUsage?.candidatesTokenCount ?? rawUsage?.output_tokens ?? rawUsage?.completion_tokens ?? 0);
        const totalTokenCount = Number(rawUsage?.totalTokenCount ?? rawUsage?.total_tokens ?? promptTokenCount + candidatesTokenCount);
        const cacheHitTokens = Number(rawUsage?.cacheHitTokens ?? rawUsage?.prompt_cache_hit_tokens ?? rawUsage?.promptTokensDetails?.cachedTokens ?? 0);
        if (!capturedUsageInfo || capturedUsageInfo.model !== model) {
            capturedUsageInfo = {
                model,
                usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0, cacheHitTokens: 0 },
            };
        }
        capturedUsageInfo.usage.promptTokenCount += promptTokenCount;
        capturedUsageInfo.usage.candidatesTokenCount += candidatesTokenCount;
        capturedUsageInfo.usage.totalTokenCount += totalTokenCount;
        capturedUsageInfo.usage.cacheHitTokens = (capturedUsageInfo.usage.cacheHitTokens ?? 0) + cacheHitTokens;
    };
    const getReadCoverage = () => {
        const total = Array.isArray(blocks) ? blocks.length : 0;
        if (total === 0) return { complete: true, covered: 0, total: 0, nextMissing: 0 };
        let nextMissing = -1;
        for (let i = 0; i < total; i++) {
            if (!readBlockCoverage.has(i)) {
                nextMissing = i;
                break;
            }
        }
        return {
            complete: nextMissing === -1,
            covered: readBlockCoverage.size,
            total,
            nextMissing: nextMissing === -1 ? total : nextMissing,
        };
    };

    while (loopCount < loopLimit) {
        const toolCallsThisTurn: ToolCall[] = [];
        textBuffer = '';
        rawBuffer = '';

        // ── Emit progress: LLM deciding ──
        info(`[single-loop] Ronda ${loopCount + 1}/${loopLimit}: consultando LLM...`);
        const roundStepIndex = 1000 + loopCount * 100;
        try {
            await Promise.resolve(send({
                reasoning_step: {
                    phase: 'plan',
                    stepIndex: roundStepIndex,
                    label: `Ronda ${loopCount + 1}/${loopLimit}`,
                    detail: 'El LLM está decidiendo si necesita herramientas o generar la respuesta final...',
                    status: 'running',
                },
            }));
        } catch {
            // A disconnected progress stream should not cancel the edit loop.
        }

        const toolsForThisRound = researchToolsLocked && !reviewOnly
            ? tools.filter(tool => !researchToolNames.has(tool.name))
            : tools;
        const streamOptions: LLMStreamOptions = {
            ...llmOptions,
            ...(isTextMode || forceFinalNoTools
                ? {} // Text mode: no tools/toolChoice passed to API
                : {
                    tools: toolsForThisRound as unknown[],
                    toolChoice: { mode: 'AUTO' },
                }),
        };
        info(`[single-loop] Ronda ${loopCount + 1}: mode=${mode} isTextMode=${isTextMode} forceFinalNoTools=${forceFinalNoTools} tools=${(streamOptions.tools as any[])?.length ?? 0}`);

        const stream = llmProvider.stream(effectiveSystem, messages, streamOptions);

        let streamChunkCount = 0;
        let streamToolCount = 0;
        let streamThoughtCount = 0;
        let streamTextChars = 0;
        let streamUsageCount = 0;
        let thoughtBuffer = ''; // Accumulate reasoning_content for DeepSeek thinking mode
        let thinkingStartedForRound = false;
        const tStreamStart = Date.now();

        for await (const chunk of stream) {
            streamChunkCount++;
            if (!isTextMode && chunk.startsWith('\x00TOOL_CALL\x00')) {
                streamToolCount++;
                try {
                    const tc = JSON.parse(chunk.slice('\x00TOOL_CALL\x00'.length));
                    if (tc && typeof tc.name === 'string') {
                        toolCallsThisTurn.push({
                            name: tc.name,
                            args: (tc.args ?? {}) as Record<string, unknown>,
                        });
                    }
                } catch {
                    warn(`[single-loop] Ronda ${loopCount + 1}: tool call malformado: ${chunk.slice(0, 200)}`);
                }
            } else if (chunk.startsWith('\x00THOUGHT\x00')) {
                streamThoughtCount++;
                const thoughtChunk = chunk.slice('\x00THOUGHT\x00'.length);
                thoughtBuffer += thoughtChunk;
                try {
                    if (!thinkingStartedForRound) {
                        thinkingStartedForRound = true;
                        await send({ thinking_start: true });
                    }
                    await send({ thinking_delta: thoughtChunk });
                } catch { /* ignore */ }
            } else if (chunk.startsWith('\x00USAGE\x00')) {
                streamUsageCount++;
                try {
                    const usagePayload = JSON.parse(chunk.slice('\x00USAGE\x00'.length));
                    const usage = usagePayload.usage ?? usagePayload;
                    const usageModel = String(usagePayload.model ?? 'unknown');
                    accumulateUsage(usageModel, usage);
                    info(`[single-loop] Ronda ${loopCount + 1}: usage — input=${usage.input_tokens ?? '?'} output=${usage.output_tokens ?? '?'} maxOutput=${usage.max_output_tokens ?? '?'}`);
                } catch { /* ignore */ }
            } else {
                streamTextChars += chunk.length;
                textBuffer += chunk;
                if (isTextMode) rawBuffer += chunk;
            }
        }

        const streamDuration = Date.now() - tStreamStart;
        info(`[single-loop] Ronda ${loopCount + 1}: stream terminó — chunks=${streamChunkCount} tools=${streamToolCount} thoughts=${streamThoughtCount} usages=${streamUsageCount} textChars=${streamTextChars} duration=${streamDuration}ms`);

        // ── Text mode: scan for tool call markers ──
        try {
            await send({
                reasoning_step: {
                    phase: 'plan',
                    stepIndex: roundStepIndex,
                    label: `Ronda ${loopCount + 1}/${loopLimit}`,
                    detail: toolCallsThisTurn.length > 0
                        ? `${toolCallsThisTurn.length} herramienta(s) seleccionada(s)`
                        : 'La ronda terminó sin solicitar herramientas',
                    status: 'completed',
                    outcome: 'ok',
                },
            });
        } catch { /* ignore */ }

        if (thinkingStartedForRound && thoughtBuffer) {
            try { await send({ thinking_end: thoughtBuffer }); } catch { /* ignore */ }
        }

        if (isTextMode && rawBuffer) {
            const parsed = parseTextToolCalls(rawBuffer);
            if (parsed.calls.length > 0) {
                toolCallsThisTurn.push(...parsed.calls);
                // Keep any text after the last complete tool_call as textBuffer
                textBuffer = parsed.remaining;
            }
        }

        // ── No tool calls → LLM is done generating ──
        if (forceFinalNoTools && toolCallsThisTurn.length > 0) {
            warn(`[single-loop] Ronda ${loopCount + 1}: herramientas ignoradas porque forceFinalNoTools=true`);
            toolCallsThisTurn.length = 0;
            textBuffer = textBuffer.trim();
        }

        if (toolCallsThisTurn.length === 0) {
            const trimmedBuffer = textBuffer.trim();
            const finalJsonShape = reviewOnly ? '{ "blocks": null }' : '{ "blocks": [...] }';
            info(`[single-loop] Ronda ${loopCount + 1}: sin herramientas — trimmedBuffer=${trimmedBuffer.length} chars, textBuffer=${textBuffer.length} chars, loopCount=${loopCount}, rawBuffer=${rawBuffer.length} chars`);

                        const isTruncatedToolCallSystemError = trimmedBuffer.includes('[SYSTEM ERROR: The tool call') && trimmedBuffer.includes('truncated due to max_tokens limit');
            if (isTruncatedToolCallSystemError && loopCount < hardLoopLimit - 1) {
                warn(`[single-loop] Ronda ${loopCount + 1}: tool call truncado por max_tokens detectado en buffer. Extendiendo loop para reintento.`);
                const nextLoopLimit = Math.min(hardLoopLimit, loopLimit + 1);
                loopLimit = nextLoopLimit;
                messages.push({
                    role: 'user',
                    content: trimmedBuffer + '\n\n[RECORDATORIO CRÍTICO] Tu llamada a herramienta se cortó porque el JSON era demasiado grande para el límite de salida del modelo. Por favor, REINTENTA la operación pero DIVÍDELA en pasos más pequeños (ej: edita solo 1 o 2 referencias a la vez en lugar de todas juntas).',
                });
                textBuffer = ''; 
                loopCount++;
                continue;
            }

            // Detect truncated/incomplete tool call markers in text (native mode fallback)
            // If the LLM started generating tool calls as text but got cut off,
            // the buffer will contain <|tool_calls|> or similar markers with no tool content.
            const looksLikeTruncatedToolCalls = trimmedBuffer.length < 200
                && (/<\|tool_calls?\|?>?\s*$/.test(trimmedBuffer)
                    || /^\s*<\|tool_calls?\|?>?\s*$/.test(trimmedBuffer)
                    || trimmedBuffer.includes('<|tool_calls'));
            const looksLikeTextToolCall = /<[\|｜][^>]*(tool_calls?|invoke)[^>]*>/i.test(trimmedBuffer)
                || /<\/[\|｜][^>]*(tool_calls?|invoke)[^>]*>/i.test(trimmedBuffer)
                || trimmedBuffer.includes('DSML');
            if (forceFinalNoTools && looksLikeTextToolCall && loopCount < hardLoopLimit - 1) {
                if (loopCount >= loopLimit - 1) {
                    loopLimit = Math.min(hardLoopLimit, loopCount + 2);
                }
                const closureJsonShape = reviewOnly ? '{ "blocks": null }' : '{ "ops": [] }';
                warn(`[single-loop] Ronda ${loopCount + 1}: DeepSeek generó tool call textual con herramientas deshabilitadas. Reintentando cierre textual.`);
                messages.push({
                    role: 'user',
                    content: [
                        '[RECORDATORIO CRÍTICO] Tu respuesta anterior intentó llamar una herramienta como texto.',
                        'Las herramientas están deshabilitadas en este cierre. NO escribas etiquetas DSML, tool_calls, invoke ni JSON de herramientas.',
                        'Responde únicamente con:',
                        '---JSON---',
                        closureJsonShape,
                        '---EXPLICACIÓN---',
                        reviewOnly
                            ? 'El informe solicitado por el usuario, en texto normal.'
                            : 'Un cierre breve en texto normal indicando que los cambios aplicados ya quedaron incorporados.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            if (looksLikeTruncatedToolCalls && loopCount < loopLimit - 1) {
                warn(`[single-loop] Ronda ${loopCount + 1}: respuesta truncada (posible tool call de texto) — raw="${trimmedBuffer.slice(0, 200)}". Reintentando ronda.`);
                messages.push({
                    role: 'user',
                    content: [
                        '[RECORDATORIO] Tu respuesta se cortó. NO uses marcadores de texto como <|tool_calls|> — usa las herramientas nativas (function calling) o genera directamente el JSON final.',
                        '',
                        'Si ya tienes toda la información necesaria, genera AHORA el resultado final:',
                        '```',
                        '---JSON---',
                        '{ "ops": [] }',
                        '---EXPLICACIÓN---',
                        'Tu explicación aquí.',
                        '```',
                    ].join('\n'),
                });
                // Also capture this as rawBuffer so text mode parser has a chance next round
                loopCount++;
                continue;
            }

            // If the LLM generated no meaningful text and didn't call tools,
            // it may be stuck or lost in context. Retry up to MAX_EMPTY_RESPONSE_RETRIES times.
            if (!trimmedBuffer && loopCount > 0) {
                emptyResponseRetries++;
                if (emptyResponseRetries > MAX_EMPTY_RESPONSE_RETRIES) {
                    // LLM is stuck in a pure-thinking loop — force final output
                    warn(`[single-loop] Ronda ${loopCount + 1}: LLM stuck after ${emptyResponseRetries} empty retries — forcing final response`);
                    forceFinalNoTools = true;
                    messages.push({
                        role: 'user',
                        content: [
                            '[CIERRE FORZADO] Has generado respuestas vacías repetidamente.',
                            'Debes generar AHORA el cierre final con los cambios ya aplicados. NO llames más herramientas.',
                            '',
                            'Formato obligatorio:',
                            '---JSON---',
                            '{"ops":[]}',
                            '---EXPLICACIÓN---',
                            'Resume los cambios ya realizados y cierra.',
                        ].join('\n'),
                    });
                } else {
                    warn(`[single-loop] Ronda ${loopCount + 1}: LLM no generó texto ni herramientas — inyectando recordatorio y reintentando (intento ${emptyResponseRetries}/${MAX_EMPTY_RESPONSE_RETRIES})`);
                    messages.push({
                        role: 'user',
                        content: [
                            '[RECORDATORIO] No se recibió tu respuesta. Debes generar AHORA el resultado final.',
                            '',
                            'Formato requerido:',
                            '```',
                            '---JSON---',
                            finalJsonShape,
                            '---EXPLICACIÓN---',
                            'Tu explicación aquí.',
                            '```',
                            '',
                            'NO llames herramientas en esta ronda. Solo genera el JSON y la explicación.',
                        ].join('\n'),
                    });
                }
                loopCount++;
                continue;
            }
            if (shouldRetryPlainTextNoEdit({
                reviewOnly,
                hasBlocks: Array.isArray(blocks) && blocks.length > 0,
                blocksModifiedByTools,
                text: trimmedBuffer,
                loopCount,
                loopLimit,
            })) {
                warn(`[single-loop] Ronda ${loopCount + 1}: texto plano sin ediciones aplicadas; solicitando accion estructurada`);
                textBuffer = '';
                messages.push({
                    role: 'user',
                    content: [
                        '[FORMATO ESTRUCTURADO REQUERIDO]',
                        blocksModifiedByTools 
                            ? 'Ya has realizado cambios en el documento, pero tu respuesta actual está en texto plano.' 
                            : 'Una respuesta en texto plano no modifica el documento.',
                        'Para cerrar la tarea, DEBES usar el formato estructurado:',
                        '---JSON---',
                        '{"ops":[]}',
                        '---EXPLICACIÓN---',
                        blocksModifiedByTools
                            ? 'Proporciona una explicación DETALLADA y COMPLETA de todos los cambios realizados y los resultados finales.'
                            : 'Explica detalladamente por qué no se aplicaron cambios y cuáles fueron tus hallazgos.',
                        'No cierres en texto plano.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            if (!reviewOnly && toolWarnings.length > 0 && warningRepairAttempts < MAX_WARNING_REPAIR_ATTEMPTS && loopCount < hardLoopLimit - 1) {
                const nextLoopLimit = Math.max(loopLimit, Math.min(hardLoopLimit, loopCount + 2));
                if (nextLoopLimit > loopLimit) {
                    loopLimit = nextLoopLimit;
                    warn(`[single-loop] Extendiendo limite de rondas a ${loopLimit}/${hardLoopLimit} por advertencias de edicion antes del cierre`);
                }
                warningRepairAttempts++;
                textBuffer = '';
                messages.push({
                    role: 'user',
                    content: [
                        '[REPARACION REQUERIDA] No generes cierre final todavia.',
                        'Hay advertencias de herramientas de edicion: algunas operaciones no se aplicaron.',
                        '',
                        toolWarnings.slice(-3).map(w => `- ${w}`).join('\n'),
                        '',
                        'Debes hacer una de estas dos cosas ahora:',
                        '1. Si todavia faltan cambios concretos, lee los bloques exactos necesarios y aplica SOLO las correcciones pendientes con edit_document usando el texto actual del documento.',
                        '2. Si una advertencia ya no aplica o no puede corregirse con los datos disponibles, genera un cierre final que indique explicitamente que la ejecucion queda incompleta y enumere que puntos no pudieron verificarse o aplicarse.',
                        '',
                        'No afirmes que todos los problemas fueron corregidos mientras existan advertencias sin resolver.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            exitReason = 'llm_finished';
            info(`[single-loop] Ronda ${loopCount + 1}: LLM terminó herramientas — generando respuesta final`);
            await send({
                reasoning_step: {
                    phase: 'reflect',
                    stepIndex: 1000 + loopCount * 100 + 90,
                    label: 'Generando respuesta final',
                    detail: 'El LLM tiene suficiente información. Escribiendo JSON y explicación...',
                    status: 'completed',
                    outcome: 'ok',
                },
            });
            break;
        }

        // ── Emit progress: tools chosen ──
        info(`[single-loop] Ronda ${loopCount + 1}/${loopLimit}: herramientas → ${toolCallsThisTurn.map(tc => tc.name).join(', ')}`);
        await send({
            reasoning_step: {
                phase: 'plan',
                stepIndex: 1000 + loopCount * 100 + 10,
                label: `${toolCallsThisTurn.length} herramienta(s) seleccionada(s)`,
                detail: toolCallsThisTurn.map(tc => tc.name.replace(/_/g, ' ')).join(', '),
                status: 'completed',
                outcome: 'ok',
            },
        });

        // Record tool calls
        allToolCalls.push(...toolCallsThisTurn);
        for (const call of toolCallsThisTurn) {
            if (call.name !== 'read_blocks' || !Array.isArray(blocks)) continue;
            const rawFrom = Number(call.args?.from);
            const rawTo = Number(call.args?.to);
            if (!Number.isFinite(rawFrom)) continue;
            const from = Math.max(0, Math.min(blocks.length - 1, Math.floor(rawFrom)));
            const requestedTo = Number.isFinite(rawTo) ? Math.floor(rawTo) : from;
            const to = Math.max(from, Math.min(blocks.length - 1, from + 29, requestedTo));
            for (let i = from; i <= to; i++) readBlockCoverage.add(i);
        }

        if (isTextMode) {
            // ── Text mode: append assistant message with tool call markers ──
            const assistantContent = toolCallsThisTurn
                .map(tc => `${TOOL_CALL_MARKER}${JSON.stringify({ name: tc.name, args: tc.args })}${TOOL_CALL_END}`)
                .join('\n');
            messages.push({ role: 'assistant', content: assistantContent });

            // Execute tools and collect results
            const resultBlocks: string[] = [];
            let sendPromise = Promise.resolve();
            const safeSend = (data: any) => {
                sendPromise = sendPromise.then(() => {
                    try {
                        return Promise.resolve(send(data)).catch(() => {});
                    } catch {
                        return undefined;
                    }
                });
                return sendPromise;
            };

            const executedTools = await Promise.all(toolCallsThisTurn.map(async (call, callIndex) => {
                const t0 = Date.now();
                const stepInfo = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
                const toolStepIndex = 1000 + loopCount * 100 + 20 + callIndex;
                await safeSend({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: stepInfo.detail || 'Ejecutando herramienta...',
                        toolName: call.name,
                        status: 'running',
                    },
                });

                let result: string;
                let status = 'ok';
                try {
                    result = await executeTool(call);
                } catch (err: any) {
                    result = `Error: ${err?.message ?? String(err)}`;
                    status = 'error';
                }

                // Reuse per-tool limits from guardToolResult (head+tail, tool-specific)
                result = guardToolResult(result, call.name);
                if (resultLooksLikeToolError(result)) status = 'error';

                const elapsed = Date.now() - t0;
                info(`[single-loop] ${call.name} → ${status === 'ok' ? 'OK' : 'ERROR'} en ${elapsed}ms (${result.length} chars)`);

                await safeSend({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: `${stepInfo.detail ? stepInfo.detail + ' · ' : ''}${status === 'ok' ? 'Completado' : 'Error'} · ${elapsed > 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${elapsed}ms`} · ${result.length} chars`,
                        toolName: call.name,
                        status: 'completed',
                        outcome: status === 'ok' ? 'ok' : 'failed',
                    },
                });

                return { call, status, result, elapsed };
            }));

            for (const { call, status, result } of executedTools) {
                if (status === 'ok' && resultLooksModified(call.name, result)) {
                    blocksModifiedByTools = true;
                }
                if (status === 'error' || resultLooksLikeWarning(call.name, result)) {
                    toolWarnings.push(`${call.name}: ${result.slice(0, 1200)}`);
                    if (call.name === 'edit_document') researchToolsLocked = true;
                } else if (call.name === 'edit_document' && status === 'ok') {
                    toolWarnings.length = 0;
                }
                // Registrar resultado de herramientas de corrección para el resumen final
                if (status === 'ok' && specializedToolNames.has(call.name)) {
                    // Extraer primera línea útil del resultado (sin prefijos de error)
                    const firstLine = result.split('\n').find(l => l.trim().length > 0) ?? result.slice(0, 120);
                    toolResultLog.push({ name: call.name, summary: firstLine.trim() });
                }

                resultBlocks.push([
                    TOOL_RESULT_MARKER,
                    `name: ${call.name}`,
                    `status: ${status}`,
                    `chars: ${result.length}`,
                    `───`,
                    result,
                    `───`,
                    TOOL_RESULT_END,
                ].join('\n'));
            }

            const usedCorrectionTool = toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name));
            const usedAuditTool = toolCallsThisTurn.some(tc => auditToolNames.has(tc.name));
            const wrapUp = usedCorrectionTool || usedAuditTool
                ? [
                    usedCorrectionTool ? '✅ La herramienta se ejecutó correctamente.' : '✅ La auditoría se ejecutó correctamente.',
                    '',
                    'AHORA:',
                    '- Si la tarea del usuario requiere OTRA herramienta especializada (correct_references, correct_in_text_citations, fix_merged_words), llámala AHORA.',
                    '- Si necesitas INSERTAR, ELIMINAR o MODIFICAR bloques (añadir referencias faltantes, eliminar huérfanas, corregir texto), usa edit_document AHORA con TODAS las operaciones en una sola llamada.',
                    '- Si YA aplicaste todos los cambios necesarios, genera el resultado final:',
                    '```',
                    '---JSON---',
                    '{ "ops": [] }',
                    '---EXPLICACIÓN---',
                    'Describe qué hizo cada herramienta y el resultado.',
                    '```',
                    '',
                    usedCorrectionTool
                        ? 'No sigas investigando si ya tienes los datos para editar. Usa edit_document.'
                        : 'Si esta es una revisión sin ediciones, puedes seguir inspeccionando lo necesario para completar la cobertura y luego emitir el informe.',
                ].join('\n')
                : '';

            messages.push({
                role: 'user',
                content: wrapUp ? wrapUp + '\n\n' + resultBlocks.join('\n') : resultBlocks.join('\n'),
            });
        } else {
            // ── Native mode: use functionCall/functionResponse parts ──
            // Include reasoning_content (thoughtBuffer) so DeepSeek thinking mode
            // can receive it back on the next API call and avoid the
            // "reasoning_content must be passed back" error.
            const assistantParts: any[] = [];
            if (thoughtBuffer) {
                assistantParts.push({ reasoningContent: thoughtBuffer });
            }
            assistantParts.push(...toolCallsThisTurn.map(tc => ({
                functionCall: { name: tc.name, args: tc.args },
            })));
            messages.push({ role: 'assistant', content: '', parts: assistantParts });

            const functionResponseParts: any[] = [];
            let sendPromiseNative = Promise.resolve();
            const safeSendNative = (data: any) => {
                sendPromiseNative = sendPromiseNative.then(() => {
                    try {
                        return Promise.resolve(send(data)).catch(() => {});
                    } catch {
                        return undefined;
                    }
                });
                return sendPromiseNative;
            };

            const executedToolsNative = await Promise.all(toolCallsThisTurn.map(async (call, callIndex) => {
                const t0 = Date.now();
                const stepInfo = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
                const toolStepIndex = 1000 + loopCount * 100 + 20 + callIndex;
                await safeSendNative({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: stepInfo.detail || 'Ejecutando herramienta...',
                        toolName: call.name,
                        status: 'running',
                    },
                });

                let result: string;
                try {
                    result = await executeTool(call);
                } catch (err: any) {
                    result = `Error: ${err?.message ?? String(err)}`;
                }

                // Reuse per-tool limits from guardToolResult (head+tail, tool-specific)
                result = guardToolResult(result, call.name);
                const isError = resultLooksLikeToolError(result);

                const elapsed = Date.now() - t0;
                info(`[single-loop] ${call.name} → ${isError ? 'ERROR' : 'OK'} en ${elapsed}ms (${result.length} chars)`);

                await safeSendNative({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: `${stepInfo.detail ? stepInfo.detail + ' · ' : ''}Completado · ${elapsed > 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${elapsed}ms`} · ${result.length} chars`,
                        toolName: call.name,
                        status: 'completed',
                        outcome: isError ? 'failed' : 'ok',
                    },
                });

                return { call, result, isError, elapsed };
            }));

            for (const { call, result, isError } of executedToolsNative) {
                emptyResponseRetries = 0; // LLM called tools — reset stuck-detection counter
                if (resultLooksModified(call.name, result)) {
                    blocksModifiedByTools = true;
                }
                if (isError || resultLooksLikeWarning(call.name, result)) {
                    toolWarnings.push(`${call.name}: ${result.slice(0, 1200)}`);
                    if (call.name === 'edit_document') researchToolsLocked = true;
                } else if (call.name === 'edit_document') {
                    toolWarnings.length = 0;
                }
                // Registrar resultado de herramientas de corrección para el resumen final
                if (correctionToolNames.has(call.name)) {
                    const firstLine = result.split('\n').find(l => l.trim().length > 0) ?? result.slice(0, 120);
                    toolResultLog.push({ name: call.name, summary: firstLine.trim() });
                }

                functionResponseParts.push({
                    functionResponse: {
                        name: call.name,
                        response: { result },
                    },
                });
            }
            const responseContent = toolCallsThisTurn
                .map((tc, i) => {
                    const resp = functionResponseParts[i]?.functionResponse?.response?.result ?? '';
                    const preview = typeof resp === 'string' ? resp.slice(0, 120) : '';
                    return `${tc.name}: ${preview}${preview.length > 119 ? '...' : ''}`;
                })
                .join('\n');

            // Si esta ronda ejecutó herramientas de corrección especializadas,
            // generar instrucciones de cierre como MENSAJE SEPARADO (nunca mezclado
            // con functionResponse parts). Esto evita que los providers tengan que
            // separar texto de tool results manualmente.
            const usedCorrectionTool = toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name));
            const usedAuditTool = toolCallsThisTurn.some(tc => auditToolNames.has(tc.name));
            const wrapUpNative = usedCorrectionTool || usedAuditTool
                ? [
                    usedCorrectionTool ? '✅ La herramienta aplicó las correcciones. Los cambios ya están en el documento.' : '✅ La auditoría se ejecutó correctamente.',
                    '---EXPLICACIÓN---',
                    'Proporciona una explicación DETALLADA y COMPLETA de qué corrigió cada herramienta, qué hallazgos hubo en la auditoría y el resultado final.',
                    'No cierres en texto plano.',
                    '',
                    usedCorrectionTool
                        ? 'No sigas investigando si ya tienes los datos para editar. Usa edit_document.'
                        : 'Si esta es una revisión sin ediciones, puedes seguir inspeccionando lo necesario para completar la cobertura y luego emitir el informe.',
                ].join('\n')
                : '';

            // Tool results: functionResponse parts only, no text mixing
            messages.push({
                role: 'user',
                content: responseContent,
                parts: functionResponseParts,
            });

            // Instructions as a SEPARATE user message — never mixed with parts.
            // Each provider serializes this cleanly without needing workarounds.
            if (wrapUpNative) {
                messages.push({
                    role: 'user',
                    content: wrapUpNative,
                });
            }
        }

        // ── Detección de rounds repetitivos de inspección ──
        if (toolCallsThisTurn.length > 0) {
            const usedEditDocumentThisTurn = toolCallsThisTurn.some(tc => tc.name === 'edit_document');
            if (usedEditDocumentThisTurn || toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name))) {
                usedSpecializedCorrection = true;
                consecutiveInspectionRounds = 0;
                consecutiveResearchRoundsWithoutEdit = 0;
                if (usedEditDocumentThisTurn) {
                    researchToolsLocked = true;
                    messages.push({
                        role: 'user',
                        content: [
                            'Ya aplicaste cambios con edit_document.',
                            'No vuelvas a buscar fuentes externas en esta tarea. Si falta algo, usa read_blocks/search_document para verificar texto local y edit_document para corregirlo.',
                            'Si los cambios ya quedaron aplicados, genera el cierre final con ---JSON--- {"ops": []} y explica el resultado.',
                        ].join('\n'),
                    });
                } else if (toolWarnings.length === 0) {
                    researchToolsLocked = false;
                } else {
                    researchToolsLocked = true;
                }
            } else if (toolCallsThisTurn.some(tc => researchToolNames.has(tc.name))) {
                // Active research is useful only for a few rounds. If it keeps happening
                // without edits, lock research tools so the next rounds must edit or close.
                consecutiveInspectionRounds = 0;
                consecutiveResearchRoundsWithoutEdit++;
                if (!reviewOnly && !blocksModifiedByTools && consecutiveResearchRoundsWithoutEdit === 3) {
                    messages.push({
                        role: 'user',
                        content: [
                            '⚠️ Ya ejecutaste varias rondas de investigacion externa sin editar el documento.',
                            'En la siguiente ronda debes elegir fuentes candidatas con la evidencia disponible y llamar edit_document con los cambios concretos en referencias y citas.',
                            'No busques equivalentes perfectos. Si una fuente no tiene reemplazo suficiente, dejala como pendiente explicito y edita solo las sustituciones seguras.',
                        ].join('\n'),
                    });
                }
                if (!reviewOnly && !blocksModifiedByTools && consecutiveResearchRoundsWithoutEdit >= 4) {
                    researchToolsLocked = true;
                    messages.push({
                        role: 'user',
                        content: [
                            '⛔ BLOQUEO DE BUSQUEDA: web_search, web_fetch, verify_reference_content_APA7 y herramientas similares quedan fuera de alcance por exceso de investigacion sin ediciones.',
                            'Debes hacer una de estas dos cosas ahora:',
                            '- Usar edit_document con TODAS las sustituciones seguras ya sustentadas por la evidencia acumulada.',
                            '- O generar el cierre con ---JSON--- {"ops": []} explicando que la ejecucion quedo incompleta y listando pendientes.',
                            'No vuelvas a buscar fuentes en internet en esta tarea.',
                        ].join('\n'),
                    });
                }
            } else if (toolCallsThisTurn.every(tc => inspectionToolNames.has(tc.name))) {
                consecutiveInspectionRounds++;
                // Warning: inject reminder before hard-close so LLM has a chance to act
                if (reviewOnly && consecutiveInspectionRounds >= 3 && !forceFinalNoTools) {
                    const coverage = getReadCoverage();
                    if (!coverage.complete) {
                        const nextTo = Math.min(coverage.total - 1, coverage.nextMissing + 29);
                        warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión, pero faltan bloques (${coverage.covered}/${coverage.total})`);
                        messages.push({
                            role: 'user',
                            content: `Aún no leíste el documento completo: cobertura ${coverage.covered}/${coverage.total} bloques. NO generes informe todavía. Continúa con read_blocks desde ${coverage.nextMissing} hasta ${nextTo}.`,
                        });
                    } else {
                        forceFinalNoTools = true;
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión — solicitando informe final`);
                    messages.push({
                        role: 'user',
                        content: [
                            'Ya leíste suficiente contexto para avanzar. NO edites el documento.',
                            'Genera AHORA el informe solicitado con ---JSON--- {"blocks":null} y ---EXPLICACIÓN---.',
                            'El informe completo visible para el usuario debe ir DESPUÉS de ---EXPLICACIÓN---. No escribas análisis antes de ---JSON---.',
                            'No uses bloques de codigo ni fences Markdown. La primera linea de tu respuesta debe ser exactamente ---JSON---.',
                            'Formato obligatorio: Markdown limpio, titulo breve, introduccion en parrafo separado, secciones como "### 1. DATOS", subsecciones como "#### 4.1 ...", etiquetas en negrita en su propia linea y hallazgos con viñetas.',
                            'No pegues encabezados con texto, no uses "---" entre secciones y no uses tablas con tabs; si haces resumen final, usa tabla Markdown con pipes.',
                            'Enumera omisiones, sobrantes, errores de formato y jerarquía según la guía del usuario.',
                        ].join('\n'),
                    });
                    }
                } else if (!usedSpecializedCorrection && consecutiveInspectionRounds === 3) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección — advirtiendo al LLM`);
                    messages.push({
                        role: 'user',
                        content: '⚠️ Has pasado 3 rondas consecutivas investigando (web_search, read_blocks, web_fetch, etc.) sin aplicar ningún cambio al documento. En la SIGUIENTE ronda DEBES llamar edit_document (u otra herramienta de edición: correct_references, fix_merged_words, enforce_parenthetical_citations) para aplicar las correcciones encontradas. Si ya tienes toda la información necesaria, NO sigas investigando — edita el documento AHORA.',
                    });
                } else if (!usedSpecializedCorrection && consecutiveInspectionRounds === 5) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección — ultima advertencia`);
                    messages.push({
                        role: 'user',
                        content: '⚠️⚠️ ÚLTIMA ADVERTENCIA: Has pasado 5 rondas sin editar. En la próxima ronda se forzará el cierre. Si tienes cambios pendientes, aplica edit_document AHORA. Si no, genera el resultado final.',
                    });
                }
                // Warning for post-correction: tell LLM to act or wrap up
                // Post-correction is TIGHT: 1 warning, then kill. The audit already found everything.
                if (usedSpecializedCorrection && consecutiveInspectionRounds === 2) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección tras corrección especializada — ÚLTIMA advertencia`);
                    messages.push({
                        role: 'user',
                        content: '⛔ ALTO. Las herramientas de corrección YA terminaron su trabajo. Has pasado 2 rondas adicionales solo inspeccionando (grep_search, search_document, read_blocks). Esto es INACEPTABLE.\n\nEN LA PRÓXIMA RONDA DEBES:\n- Usar edit_document para aplicar los cambios pendientes, O\n- Usar web_search para buscar fuentes de citas huérfanas, O\n- Generar el resultado final con ---JSON--- {"ops": []}.\n\nPROHIBIDO: grep_search, search_document, read_blocks. La auditoría YA encontró todo.\nSi la siguiente ronda es de inspección, el loop se cerrará forzosamente.',
                    });
                }
                if (usedSpecializedCorrection && consecutiveInspectionRounds >= 3) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección tras corrección especializada — forzando cierre`);
                    exitReason = 'excessive_inspection';
                    const correctionDetails = toolResultLog.length > 0
                        ? toolResultLog.map(r => `• **${r.name.replace(/_/g, ' ')}**: ${r.summary}`).join('\n')
                        : 'Las herramientas de corrección fueron ejecutadas.';
                    textBuffer = `---JSON---\n{"ops": []}\n---EXPLICACIÓN---\nSe aplicaron las siguientes correcciones al documento:\n\n${correctionDetails}`;
                    break;
                }
                if (reviewOnly && consecutiveInspectionRounds >= 5 && getReadCoverage().complete && !forceFinalNoTools) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión — forzando informe pendiente`);
                    exitReason = 'excessive_inspection';
                    textBuffer = '---JSON---\n{"blocks":null}\n---EXPLICACIÓN---\nNo se pudo generar el informe final antes del límite de inspección. Reintenta la revisión; el documento no fue modificado.';
                    break;
                }
                if (!reviewOnly && consecutiveInspectionRounds >= 6) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección sin acción — permitiendo continuar por documento grande`);
                    const coverage = getReadCoverage();
                    const coverageNote = coverage.total > 0
                        ? `Cobertura local leida: ${coverage.covered}/${coverage.total} bloques.`
                        : 'Continua leyendo solo si necesitas mas evidencia local.';
                    messages.push({
                        role: 'user',
                        content: [
                            'Has acumulado varias rondas de lectura sin editar.',
                            coverageNote,
                            'Puedes seguir leyendo si el documento es grande y aun falta contexto necesario.',
                            'Cuando tengas evidencia suficiente, aplica cambios con edit_document o una herramienta especializada; si determinas que no hay cambios seguros, cierra explicando esa conclusion sin afirmar que editaste.',
                        ].join('\n'),
                    });
                }
            } else {
                consecutiveInspectionRounds = 0;
            }
        }

        const reachedSoftLimit = loopCount + 1 >= softLoopLimit;
        const nextRoundWouldExhaustLimit = loopCount + 1 >= loopLimit;
        if (reachedSoftLimit && !softLimitNoticeSent && !reviewOnly && !textBuffer.trim()) {
            softLimitNoticeSent = true;
            warn(`[single-loop] Limite suave ${softLoopLimit} alcanzado; continuando hasta ${hardLoopLimit} mientras haya progreso`);
            messages.push({
                role: 'user',
                content: [
                    `[PRESUPUESTO SUAVE ALCANZADO] Ya llegaste a ${softLoopLimit} rondas, pero puedes continuar si necesitas leer o editar mas partes del documento.`,
                    'No cierres solo por el contador. Sigue trabajando por pasos si hay progreso real.',
                    'Cuando termines las ediciones y verificaciones necesarias, genera el cierre final con ---JSON--- {"ops": []} y ---EXPLICACION---.',
                ].join('\n'),
            });
        }
        const canAddFinalizationRoundAfterEdit = !reviewOnly
            && (nextRoundWouldExhaustLimit || reachedSoftLimit)
            && toolCallsThisTurn.some(call => call.name === 'edit_document')
            && blocksModifiedByTools
            && toolWarnings.length === 0
            && !textBuffer.trim()
            && !finalizationReserved;
        if (canAddFinalizationRoundAfterEdit) {
            finalizationReserved = true;
            forceFinalNoTools = true;
            warn(`[single-loop] Reservando cierre textual tras edit_document`);
            messages.push({
                role: 'user',
                content: [
                    '[CIERRE REQUERIDO]',
                    'Ya aplicaste los cambios con edit_document.',
                    'No llames mas herramientas. Genera ahora el cierre final con:',
                    '---JSON---',
                    '{"ops":[]}',
                    '---EXPLICACIÓN---',
                    'Proporciona una explicación DETALLADA y COMPLETA de todos los cambios realizados (agregados o modificados), las fuentes verificadas y cualquier limitación o punto que no se pudo validar.',
                ].join('\n'),
            });
        }
        const canAddFinalizationRoundAfterVerificationRead = !reviewOnly
            && (nextRoundWouldExhaustLimit || reachedSoftLimit)
            && toolCallsThisTurn.every(call => inspectionToolNames.has(call.name))
            && blocksModifiedByTools
            && toolWarnings.length === 0
            && !textBuffer.trim()
            && !canAddFinalizationRoundAfterEdit
            && !finalizationReserved;
        if (canAddFinalizationRoundAfterVerificationRead) {
            finalizationReserved = true;
            forceFinalNoTools = true;
            warn(`[single-loop] Reservando cierre textual tras verificacion local`);
            messages.push({
                role: 'user',
                content: [
                    '[CIERRE REQUERIDO]',
                    'Ya aplicaste cambios al documento y acabas de verificar bloques locales.',
                    'No llames mas herramientas. Genera ahora el cierre final con:',
                    '---JSON---',
                    '{"ops":[]}',
                    '---EXPLICACIÓN---',
                    'Resume las ediciones aplicadas, menciona cualquier operación omitida o pendiente real, y no afirmes verificaciones que no realizaste.',
                ].join('\n'),
            });
        }

        loopCount++;
    }

    if (!textBuffer.trim() && blocksModifiedByTools) {
        exitReason = exitReason || 'max_loops';
        const correctionDetails = toolResultLog.length > 0
            ? toolResultLog.map(r => `- **${r.name.replace(/_/g, ' ')}**: ${r.summary}`).join('\n')
            : 'Se aplicaron algunas ediciones mediante herramientas, pero el cierre final no fue generado por el modelo.';
        textBuffer = [
            '---JSON---',
            '{"ops": []}',
            `---EXPLICACI${String.fromCharCode(211)}N---`,
            'Se alcanzo el limite de iteraciones antes de una verificacion final. El documento incluye las ediciones que si se aplicaron, pero la ejecucion debe tratarse como incompleta hasta revisar los pendientes.',
            '',
            correctionDetails,
        ].join('\n');
        warn(`[single-loop] Synthesized incomplete fallback response after max_loops with modified blocks`);
    } else if (!textBuffer.trim() && !blocksModifiedByTools) {
        exitReason = exitReason || 'max_loops';
        const usedTools = allToolCalls.map(call => call.name).join(', ') || 'ninguna';
        textBuffer = [
            '---JSON---',
            '{"ops": []}',
            `---EXPLICACI${String.fromCharCode(211)}N---`,
            'La ejecucion alcanzo el limite de iteraciones sin aplicar cambios al documento.',
            '',
            `Herramientas usadas: ${usedTools}.`,
            '',
            'No se realizaron modificaciones. Reintenta con un alcance mas acotado o selecciona las fuentes concretas que deben reemplazarse.',
        ].join('\n');
        warn(`[single-loop] Synthesized incomplete fallback response after max_loops without edits`);
    }
    // Strip any unprocessed tool call/result markers from the final text.
    // Uses indexOf instead of regex — immune to encoding quirks, invisible chars,
    // catastrophic backtracking, and other regex edge cases.
    const cleanText = stripAllToolMarkers(textBuffer ?? '').trim();

    // Debug: log what the LLM actually generated when the final text is empty
    if (!cleanText && textBuffer) {
        warn(`[single-loop] Final text became empty after stripping. Raw textBuffer (${textBuffer.length} chars): ${JSON.stringify(textBuffer.slice(0, 300))}`);
    }

    if (capturedUsageInfo) {
        const costBreakdown = calculateGeminiCost(capturedUsageInfo.model, capturedUsageInfo.usage);
        if (costBreakdown) {
            await send({
                cost_info: {
                    model: costBreakdown.model,
                    inputTokens: costBreakdown.inputTokens,
                    outputTokens: costBreakdown.outputTokens,
                    cacheHitTokens: costBreakdown.cacheHitTokens,
                    billableInputTokens: costBreakdown.billableInputTokens,
                    inputCost: costBreakdown.inputCost,
                    outputCost: costBreakdown.outputCost,
                    totalCost: costBreakdown.totalCost,
                    currency: costBreakdown.currency,
                },
            });
        }
    }

    return { text: cleanText, blocks: normalizeBlocksSpacing(blocks), toolCalls: allToolCalls, loopCount, exitReason, blocksModifiedByTools, toolWarnings };
}

/**
 * Elimina TODOS los marcadores <|tool_call|>...</|tool_call|> y
 * <|tool_result|>...</|tool_result|> del texto usando indexOf.
 * Mucho más robusto que regex porque no sufre backtracking catastrófico
 * ni falla con caracteres invisibles o encoding raro del LLM.
 */
function stripAllToolMarkers(text: string): string {
    let result = text;

    // Strip <|tool_call|>...<|/tool_call|> blocks (all variants)
    while (true) {
        const openMatch = findEarliest(result, TOOL_CALL_OPEN_VARIANTS, 0);
        if (!openMatch) break;
        const start = openMatch.index;
        const closeMatch = findEarliest(result, TOOL_CALL_CLOSE_VARIANTS, start + openMatch.len);
        if (!closeMatch) {
            result = result.slice(0, start);
            break;
        }
        result = result.slice(0, start) + result.slice(closeMatch.index + closeMatch.len);
    }

    // Strip <|tool_result|>...<|/tool_result|> blocks (all variants)
    while (true) {
        const openMatch = findEarliest(result, TOOL_RESULT_OPEN_VARIANTS, 0);
        if (!openMatch) break;
        const start = openMatch.index;
        const closeMatch = findEarliest(result, TOOL_RESULT_CLOSE_VARIANTS, start + openMatch.len);
        if (!closeMatch) {
            result = result.slice(0, start);
            break;
        }
        result = result.slice(0, start) + result.slice(closeMatch.index + closeMatch.len);
    }

    // Strip wrapper tags like <|tool_calls|> or <|/tool_calls|>
    result = result.replace(/<\|[\\]?\/?tool_calls\|?>/g, '');

    return result;
}

// ── Handler principal ─────────────────────────────────────────────────────────

export async function POST(req: Request) {
    const body = await req.json();
    let blocks = body.blocks;
    const {
        message,
        history,
        provider,
        apiKey: bodyApiKey,
        githubToken: requestGithubToken,
        copilotModel,
        copilotReasoningEffort,
        fallbackModels: rawFallbackModels,
        webSearchPrimaryModel,
        cliFallbackToApiEnabled = false,
        streaming = true,
        chatImage: chatImages,
        claudeCodePath,
        claudeCodeModel,
        selectionContext,
        userMemory,
        solvingComment,
        relatedComments,
        compressedComments,
        disableEnrichment = false,
        sessionId,
        claudeCodeSessionId,
        codexSessionId,
        zaiModels,
        webSearchApiKey,
        webSearchBackend,
        codexToken: bodyCodexToken,
        codexModel,
        codexReasoningEffort,
        codexTextVerbosity,
        codexManagedWebSearchEnabled = true,
        codexNativeWebSearchEnabled = false,
        codexNativeWebSearchMode = 'cached',
        codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize,
        ollamaBaseUrl,
        ollamaModelId,
        deepseekModel,
        chatMode,
        approvedPlan,
    } = body;

    // Resolver token Codex: prioridad request body → variable de entorno
    const codexToken = bodyCodexToken?.trim() || process.env.OPENAI_CODEX_TOKEN?.trim() || undefined;
    // Resolver GitHub token: prioridad request body → variables de entorno (mismas que usa resolveGitHubTokenFromSources)
    const githubToken = (requestGithubToken as string | undefined)?.trim()
        || process.env.COPILOT_GITHUB_TOKEN?.trim()
        || process.env.GH_TOKEN?.trim()
        || process.env.GITHUB_TOKEN?.trim()
        || process.env.GITHUB_PAT?.trim()
        || undefined;
    if (!githubToken) {
        warn('[setup] No se encontró githubToken en el request ni en variables de entorno (COPILOT_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN, GITHUB_PAT). fix_merged_words usará el cache de Copilot si existe.');
    }

    if (!message && !(Array.isArray(chatImages) && chatImages.length)) {
        return new Response(sse({ error: 'Message is required' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
        });
    }


    const encoder = new TextEncoder();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    let streamAborted = false;

    const isStreamAbortError = (error: unknown): boolean => {
        const message = String((error as any)?.message ?? error ?? '').toLowerCase();
        return message.includes('responseaborted')
            || message.includes('aborted')
            || message.includes('invalid state: writablestream is closed');
    };

    const send = async (data: object) => {
        if (streamAborted) return;
        try {
            await writer.write(encoder.encode(sse(data)));
        } catch (error) {
            if (isStreamAbortError(error)) {
                streamAborted = true;
                throw error;
            }
            throw error;
        }
    };

    // Ejecutar en background para poder devolver el stream inmediatamente
    (async () => {
        try {
            const fallbackModels = normalizeGeminiRestFallbackModels(rawFallbackModels);

            // Callback para que prepareHistory pueda llamar al modelo y resumir el historial antiguo
            const callModelForSummary = (systemPrompt: string, prompt: string, signal?: AbortSignal) =>
                generateWithProvider({
                    signal,
                    provider,
                    prompt,
                    systemPrompt,
                    apiKey: bodyApiKey,
                    githubToken,
                    copilotModel,
                    copilotReasoningEffort,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    claudeCodePath,
                    claudeCodeModel,
                    zaiModels,
                    codexToken,
                    codexModel,
                    codexReasoningEffort,
                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                    codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                });

            // Preparar historial: limita por turnos, estima tokens y resume si supera el presupuesto
            const { messages: recentHistory, hasSummary } = await prepareHistory(
                Array.isArray(history) ? history : [],
                MAX_HISTORY_TURNS,
                HISTORY_TOKEN_BUDGET,
                callModelForSummary,
            );
            if (hasSummary) {
                await send({ thought: 'Historial resumido para optimizar el contexto.' });
            }
            info(`[history] turns=${recentHistory.length} chars≈${recentHistory.reduce((s, m) => s + m.content.length, 0)} hasSummary=${hasSummary}`);
            
            const _historyContext = recentHistory.length > 0
                ? `\n\n[CONTEXTO HISTÓRICO DE LA CONVERSACIÓN]:\n${recentHistory.map(m => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content}`).join('\n\n')}`
                : '';

            const requestedChatMode = chatMode === 'plan' ? 'plan' : 'edit';
            const userMessage = String(message);
            const approvedPlanPayload = approvedPlan && typeof approvedPlan === 'object'
                ? {
                    originalRequest: typeof approvedPlan.originalRequest === 'string' ? approvedPlan.originalRequest.trim() : '',
                    planText: typeof approvedPlan.planText === 'string' ? approvedPlan.planText.trim() : '',
                }
                : null;
            const approvedPlanInstruction = requestedChatMode === 'edit' && approvedPlanPayload?.planText
                ? [
                    'EJECUCION DE PLAN APROBADO POR EL USUARIO.',
                    'No vuelvas a planificar ni pidas aprobacion de nuevo. Ejecuta el plan aprobado usando herramientas de edicion del documento.',
                    'Antes de cerrar, verifica el resultado contra el plan aprobado. El cierre visible debe incluir una seccion breve titulada "**Cumplimiento del plan aprobado**" con:',
                    '- Ubicacion final de la insercion o cambios principales.',
                    '- Elementos del plan que quedaron aplicados.',
                    '- Referencias/citas agregadas o actualizadas.',
                    '- Diferencias frente al plan aprobado, si las hubo. Si no hubo diferencias relevantes, dilo explicitamente.',
                    '- Pendientes o puntos no verificables, si existen. Si todo quedo verificado, dilo explicitamente.',
                    'No afirmes cumplimiento total si no verificaste los bloques relevantes despues de editar. Usa herramientas de lectura/busqueda del documento para comprobar estructura, tablas, totales, citas y referencias cuando el plan lo requiera.',
                    approvedPlanPayload.originalRequest ? `\nSolicitud original:\n${approvedPlanPayload.originalRequest}` : '',
                    `\nPlan aprobado:\n${approvedPlanPayload.planText}`,
                ].filter(Boolean).join('\n')
                : '';
            const imageNote = (Array.isArray(chatImages) && chatImages.length)
                ? `\n[El usuario ha adjuntado ${chatImages.length} imagen${chatImages.length > 1 ? 'es' : ''}. Analízalas visualmente y responde en base a su contenido. Para insertar la imagen en el CUERPO del documento, crea un bloque Figure con src: "__ATTACHED_IMAGE_0__". Para insertar la imagen en el ENCABEZADO de todas las páginas (si el usuario pide logo en encabezado, header, membrete o en todas las páginas), crea un bloque HeaderImage con src: "__ATTACHED_IMAGE_0__". El servidor reemplaza automáticamente ese token por el base64 real. NO usa Generador_de_Graficas para insertar imágenes adjuntas. Ejemplos: Figure→{"type":"Figure","metadata":{"title":"Título","src":"__ATTACHED_IMAGE_0__","note":"Nota APA 7."}} | HeaderImage→{"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__","width":90}}]`
                : '';

            const currentUserIntent = approvedPlanInstruction || userMessage.trim();
            const intentMessageBase = currentUserIntent ? currentUserIntent + imageNote : imageNote.trim();
            const effectiveMessage = buildEffectiveMessage(currentUserIntent || userMessage, recentHistory) + imageNote;


            const hasDocument = Array.isArray(blocks) && blocks.length > 0;
            if (false) {
                info('[disabled-direct-edit]');
                await send({ status: 'thinking' });
                const chain = createThinkingChain();
                const directStep = addStep(chain, {
                    phase: 'execute',
                    label: 'Corrección directa',
                    detail: 'Normalizando espaciado seguro sin usar LLM ni herramientas externas',
                    status: 'running',
                });
                await send({ reasoning_step: directStep });
                const directResult = normalizeDocumentSpacingBlocks(blocks);
                await send({
                    reasoning_step: {
                        ...directStep,
                        status: 'completed',
                        outcome: 'ok',
                        detail: `${directResult.changedCount} campo(s) normalizado(s)`,
                    },
                });
                await send({
                    blocks: directResult.blocks,
                    explanation: 'Hecho.',
                });
                await writer.close();
                return;
            }
            const focalIndices = new Set<number>([
                ...((selectionContext as { blockIndices?: number[] } | null)?.blockIndices ?? []),
                ...((solvingComment as { blockIndices?: number[] } | null)?.blockIndices ?? []),
            ]);

            // Scope detection: si el edit apunta a una sección específica, mandamos solo esa
            // Usa clasificación LLM minimal (con timeout 2s + fallback a 'full') para docs grandes
            let editScope = hasDocument
                ? await classifyEditScopeLLM(intentMessageBase, blocks.length, callModelForSummary)
                : 'full';
            let sectionInfo = (editScope !== 'full' && hasDocument) ? extractSection(editScope, blocks) : null;
            // focusedBlocks y blocksJson se calculan después del pre-filtrado semántico

            // Cargar skills para routing hints en el planner
            // En desarrollo, invalidar el cache de skills en cada request para que los cambios
            // en los archivos .md tomen efecto sin reiniciar el servidor
            if (process.env.NODE_ENV !== 'production') invalidateSkillsCache();
            const loadedSkills = loadSkills();

            // Emitir estado inicial para mantener la conexión viva
            await send({ status: 'thinking' });

            // ── Thinking chain: razonamiento visible ────────────────────────────────────────────────────────────
            const chain = createThinkingChain();

            // Paso 1: clasificar la tarea
            const classifiedTaskType = await classifyTaskTypeLLM(intentMessageBase, hasDocument, callModelForSummary);
            const {
                taskType,
                reviewOnly,
                planOnly,
                intentMessage,
            } = resolveChatModeTaskState({ chatMode, classifiedTaskType, intentMessageBase });
            info(`[task] type=${taskType} requestedMode=${requestedChatMode} editScope=${editScope} hasDocument=${hasDocument}`);
            const planStep = addStep(chain, {
                phase: 'plan',
                label: 'Analizando solicitud',
                detail: hasDocument
                    ? editScope !== 'full' ? `Enfocado en: ${editScope}` : ''
                    : 'Sin documento, modo consulta',
            });
            await send({ reasoning_step: planStep });

            // ── Herramientas AI: agentic tool loop ──────────────────────────────────────────────────────────────
            let webContext = '';
            let verifyContext = '';
            let doiContext = '';
            let referenceContentContext = '';
            let skillContext = '';
            let longFormContext = '';
            let longFormDraftContext = '';
            let citationCorrectionResult: Awaited<ReturnType<typeof runCitationCorrectionWithAi>> | null = null;
            let citationAuditResult: Awaited<ReturnType<typeof runCitationAuditWithAi>> | null = null;
            let referenceCorrectionResult: Awaited<ReturnType<typeof runReferenceCorrectionWithAi>> | null = null;
            let parentheticalCitationResult: ReturnType<typeof enforceParentheticalInTextCitations> | null = null;
            let furSummary: { deletedCount: number; total: number; details: string[] } | null = null;
            let longFormToolApplied = false;
            let activatedSkillRole: string | null = null;

            const effectiveApiKey = (webSearchApiKey as string | undefined)?.trim() || (bodyApiKey as string | undefined)?.trim() || process.env.GEMINI_API_KEY;
            const availablePlannerToolNames = new Set(
                getAvailableToolDeclarations({
                    provider,
                    apiKey: effectiveApiKey,
                    codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled),
                    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                }).map(tool => tool.name),
            );
            const memoryContext = formatMemoryForPrompt(Array.isArray(userMemory) ? (userMemory as MemoryEntry[]) : []);
            const docTitle =
                blocks?.find((b: any) => b.type === 'TitlePage')?.metadata?.title?.trim()
                ?? blocks?.find((b: any) => ['Title', 'Heading1'].includes(b.type))?.text?.trim()
                ?? '';
            // Extracto temático: primeros párrafos con contenido real (no headings estructurales)
            const docHeadings: string[] = Array.isArray(blocks)
                ? blocks
                    .filter((b: any) => b.type === 'Paragraph' && b.text?.trim().length > 40)
                    .map((b: any) => (b.text as string).trim().slice(0, 200))
                    .slice(0, 3)
                : [];
            const aiLongFormPlan = await inferLongFormSubagentPlanWithAi({
                userMessage: intentMessage,
                docTitle,
                provider,
                apiKey: bodyApiKey as string | undefined,
                githubToken: githubToken as string | undefined,
                copilotModel: copilotModel as string | undefined,
                copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                fallbackModels,
                cliFallbackToApiEnabled,
                claudeCodePath: claudeCodePath as string | undefined,
                claudeCodeModel: claudeCodeModel as string | undefined,
                zaiModels,
                codexToken,
                codexModel,
                codexReasoningEffort,
                codexTextVerbosity,
                codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                codexNativeWebSearchAllowedDomains: Array.isArray(codexNativeWebSearchAllowedDomains) ? codexNativeWebSearchAllowedDomains.filter((item: unknown): item is string => typeof item === 'string') : undefined,
                codexNativeWebSearchContextSize: (codexNativeWebSearchContextSize === 'low' || codexNativeWebSearchContextSize === 'medium' || codexNativeWebSearchContextSize === 'high') ? codexNativeWebSearchContextSize : undefined,
                ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
            });

            let toolContextStr = '';
            let documentToolContext = ''; // resultados de search_document/read_blocks → visibles para el editor principal
            const documentToolKeys = new Set<string>(); // deduplicar: evitar inyectar el mismo rango/query dos veces
            let loopCount = 0;
            let consecutiveEmptyRounds = 0; // AR-3: rondas sin herramientas o sin resultados útiles
            const MAX_CONSECUTIVE_EMPTY_ROUNDS = 2;
            let citationCorrectionRetries = 0; // Fix #1: reintentos de corrección tras auditoría
            const MAX_CITATION_CORRECTION_RETRIES = 3;
            let loopExitReason = 'max_loops';
            const documentReadRanges = new Set<string>(); // AR-4: rangos de bloques ya leídos
            const fetchedBlockIndices = new Set<number>(); // índices ya leídos con JSON completo (search_document full_json)
            let recommendedNextReferenceIndex = 0; // Seguimiento estricto de paginación para referencias
            const executedToolNames: string[] = [];
            const executedToolKeys = new Set<string>();
            const toolExecutionRecords: ToolExecutionRecord[] = [];
            const toolExecutionByKey = new Map<string, ToolExecutionRecord>();
            const loopDetectionState = createLoopDetectionState();
            const cumulativePlannerOps: any[] = [];
            let fetchedReferenceEndIndex = 0;
            let referenceCorrectionRequested = false;
            let inTextCitationValidationRequested = false;
            let correctInTextCitationRequested = false;
            let auditInTextCitationRequested = false;

            invalidateSkillsCache(); // Útil para reflejar cambios en archivos .md de skills inmediatamente

            // Clasificar complejidad y determinar maxLoops dinámico
            const referenceCount = blocks?.filter((b: any) => b.type === 'Reference').length ?? 0;
            
            const initialComplexity = classifyTaskComplexity(
                intentMessage,
                hasDocument,
                editScope,
                !!aiLongFormPlan,
                undefined,
                blocks?.length,
                referenceCount,
            );
            let complexity = initialComplexity.complexity;
            const dynamicMaxLoops = initialComplexity.maxLoops;
            info(`[task] complexity=${complexity} maxLoops=${dynamicMaxLoops} blocks=${blocks?.length ?? 0} refs=${referenceCount}`);

            // Emitir el plan de tarea al frontend (pasos visibles antes del bucle)
            const initialTaskPlan = buildTaskPlanPayload(
                taskType,
                buildVisibleTaskSteps(taskType, complexity, [], [], editScope, hasDocument),
                dynamicMaxLoops,
                [],
            );
            await send({ task_plan: initialTaskPlan });

            // ── NEW PATH: Single-LLM-loop (feature flag SINGLE_LOOP_ENABLED) ─────────────────
            const USE_SINGLE_LOOP = process.env.SINGLE_LOOP_ENABLED !== 'false';
            const NATIVE_PROVIDERS = new Set(['gemini-api', 'github-copilot', 'deepseek']);
            const TEXT_PROVIDERS = new Set(['ollama', 'zai', 'claude-code', 'gemini-cli', 'openai-codex']);
            const ALL_SINGLE_LOOP_PROVIDERS = new Set([...NATIVE_PROVIDERS, ...TEXT_PROVIDERS]);
            if (USE_SINGLE_LOOP && ALL_SINGLE_LOOP_PROVIDERS.has(provider)) {
                const loopMode: 'native' | 'text' = NATIVE_PROVIDERS.has(provider) ? 'native' : 'text';
                try {
                    info('[single-loop] Starting single-LLM-loop path');
                    let blocksModifiedByTools = false;
                    const loopStep = addStep(chain, { phase: 'plan', label: 'Iniciando loop unificado', detail: 'El LLM decidirá herramientas y generará la respuesta final' });
                    await send({ reasoning_step: loopStep });

                    // Build tool declarations
                    const reviewOnlyBlockedToolNames = new Set([
                        'add_comments',
                        'edit_comments',
                        'resolve_comments',
                        'edit_chart',
                        'edit_document',
                        'correct_in_text_citations',
                        'enforce_parenthetical_citations',
                        'correct_references',
                        'fix_merged_words',
                        'find_unused_references',
                    ]);
                    const allToolDeclarations = getAvailableToolDeclarations({
                        provider,
                        apiKey: effectiveApiKey,
                        codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled),
                        sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                    }).filter(tool => {
                        if (!reviewOnly) return true;
                        return !reviewOnlyBlockedToolNames.has(tool.name);
                    });

                    // Build initial user message with document + task
                    const initialPrompt = buildMainEditorPrompt({
                        webContext: '',
                        verifyContext: '',
                        doiContext: '',
                        skillContext: '',
                        longFormContext: '',
                        longFormDraftContext: '',
                        intentMessage,
                        effectiveMessage: intentMessage,
                        hasDocument,
                        sectionInfo,
                        editScope,
                        blocksJson: null,
                        blocks,
                        agentRole: 'writer',
                        selectionContext: selectionContext as { blockIndices: number[]; selectedText: string } | undefined,
                        commentContext: '',
                        focalIndices,
                        documentToolContext: '',
                        referenceContentContext: '',
                        executionEvidenceContext: '',
                        promptVariant: selectPromptVariant(provider),
                        singleLoopMode: true,
                        reviewOnly,
                        planOnly,
                    });

                    // Prepare messages: history + initial user prompt
                    const editorMessages: LLMMessage[] = [
                        ...recentHistory.map(m => ({
                            role: m.role as 'user' | 'assistant',
                            content: m.content,
                        })),
                        { role: 'user' as const, content: initialPrompt },
                    ];

                    // System prompt from main_editor skill or default
                    const systemPrompt = findSkill('main_editor')?.body
                        ?? "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, búsquedas o capacidades del sistema.";

                    // Create LLM provider
                    const llmProviderForLoop = createProvider({
                        type: provider,
                        apiKey: bodyApiKey as string | undefined,
                        githubToken: githubToken as string | undefined,
                        copilotModel: copilotModel as string | undefined,
                        copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        claudeCodePath: claudeCodePath as string | undefined,
                        claudeCodeModel: claudeCodeModel as string | undefined,
                        codexToken,
                        codexModel,
                        codexReasoningEffort,
                        ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                        ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                        deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
                    });

                    // Bind executeTool with all required params
                    // Intercepts edit_document (applyOps), citation/reference tools, and delegates
                    // everything else to the actual executeTool function.
                    const llmToolProviderInputForLoop = {
                        provider,
                        apiKey: bodyApiKey as string | undefined,
                        githubToken: githubToken as string | undefined,
                        copilotModel: copilotModel as string | undefined,
                        copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        claudeCodePath: claudeCodePath as string | undefined,
                        claudeCodeModel: claudeCodeModel as string | undefined,
                        zaiModels,
                        codexToken,
                        codexModel,
                        codexReasoningEffort,
                        codexTextVerbosity,
                        codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                        codexNativeWebSearchMode: (codexNativeWebSearchMode === 'live' ? 'live' : 'cached') as 'live' | 'cached' | undefined,
                        codexNativeWebSearchAllowedDomains: Array.isArray(codexNativeWebSearchAllowedDomains) ? codexNativeWebSearchAllowedDomains.filter((item: unknown): item is string => typeof item === 'string') : undefined,
                        codexNativeWebSearchContextSize: (codexNativeWebSearchContextSize === 'low' || codexNativeWebSearchContextSize === 'medium' || codexNativeWebSearchContextSize === 'high') ? codexNativeWebSearchContextSize : undefined,
                        ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                        ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                        deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
                        deepseekApiKey: provider === 'deepseek' ? (bodyApiKey as string | undefined) : undefined,
                    };

                    const boundExecuteTool = async (call: ToolCall): Promise<string> => {
                        // ── edit_document: apply ops to blocks ──
                        if (call.name === 'edit_document') {
                            const rawOps: any[] = Array.isArray(call.args?.ops) ? call.args.ops : [];
                            if (rawOps.length > 0) {
                                const riskyRewrite = detectRiskyDeleteInsertRewrite(rawOps);
                                if (riskyRewrite) {
                                    warn(`[single-loop edit_document] ${riskyRewrite}`);
                                    return `ERROR DE SEGURIDAD: ${riskyRewrite} Reintenta con sort_references si quieres ordenar referencias, con operaciones move para reordenar otros bloques existentes, o patch_text/modify para corregir texto puntual. Despues verifica el rango editado con read_blocks.`;
                                }
                                const applyResult = applyOps(blocks!, rawOps);
                                blocks = applyResult.blocks;
                                const changedUnits = applyResult.appliedCount ?? 0;
                                const appliedOps = countAppliedOpsForDisplay(rawOps.length, changedUnits, applyResult.warnings);
                                const structuredResults = formatApplyOpResults(applyResult.results);
                                if (changedUnits > 0) {
                                    blocksModifiedByTools = true;
                                    if (sessionId) snapshotVersion(sessionId, blocks, intentMessage || message || '');
                                }
                                if (applyResult.warnings?.length > 0) {
                                    warn(`[single-loop edit_document] warnings: ${applyResult.warnings.join('; ')}`);
                                }
                                info(`[single-loop edit_document] ${appliedOps}/${rawOps.length} ops aplicadas en RAM (${changedUnits} cambio(s) internos)`);
                                if (changedUnits === 0 && rawOps.length > 0) {
                                    return `ERROR: Ninguna de las ${rawOps.length} operaciones se pudo aplicar. Las frases de búsqueda NO coinciden con el texto real del documento. DEBES usar read_blocks para leer los bloques que quieres editar, copiar el texto EXACTO (incluyendo puntuación, acentos, mayúsculas) y usarlo como oldText/search. No fabriques el texto de búsqueda de memoria. Advertencias: ${applyResult.warnings.join('; ')}${structuredResults}`;
                                }
                                if (applyResult.warnings?.length > 0) {
                                    return `EDICIÓN PARCIAL: ${appliedOps}/${rawOps.length} operaciones se aplicaron (${changedUnits} cambio(s) internos), pero quedaron operaciones omitidas. NO declares la tarea como completada hasta reparar o verificar estas advertencias. Advertencias: ${applyResult.warnings.join('; ')}${structuredResults}`;
                                }
                                return `Operaciones aplicadas con éxito. ${appliedOps}/${rawOps.length} operaciones ejecutadas (${changedUnits} cambio(s) internos).${applyResult.warnings?.length ? ' Advertencias: ' + applyResult.warnings.join('; ') : ''}${structuredResults}`;
                            }
                            return 'Error: edit_document requiere un arreglo ops con al menos una operación ejecutable.';
                        }

                        // ── correct_in_text_citations: run citation correction ──
                        if (call.name === 'correct_in_text_citations') {
                            const t0 = Date.now();
                            const keepAlive = setInterval(() => { send({ status: 'thinking' }).catch(() => {}); }, 15000);
                            const result = await runCitationCorrectionWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInputForLoop,
                                userMessage: intentMessage,
                                signal: AbortSignal.timeout(300_000),
                            }).finally(() => clearInterval(keepAlive));
                            blocks = result.blocks;
                            const modCount = countStructuredReviewChanges(result);
                            if (modCount > 0) { blocksModifiedByTools = true; if (sessionId) snapshotVersion(sessionId, blocks, intentMessage || message || ''); }
                            info(`[single-loop correct_in_text_citations] ${modCount} bloques ajustados (${Date.now() - t0}ms)`);
                            return [
                                `━━━ HERRAMIENTA: correct_in_text_citations ━━━`,
                                `Resultado: ${modCount > 0 ? `${modCount} bloques con citas ajustados` : 'Sin cambios pendientes en citas intratextuales'}.`,
                                `Explicación: ${normalizeSpacing(result.explanation ?? 'Revisión completada.')}`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                        }

                        // ── correct_references: run reference correction ──
                        if (call.name === 'correct_references') {
                            const t0 = Date.now();
                            const lookupContext = await buildReferenceLookupContext(
                                intentMessage, blocks ?? [], effectiveApiKey, disableEnrichment,
                            );
                            const combinedCtx = [lookupContext, referenceContentContext || ''].filter(Boolean).join('\n\n');
                            const result = await runReferenceCorrectionWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInputForLoop,
                                userMessage: intentMessage,
                                lookupContext: combinedCtx,
                                disableEnrichment,
                                signal: AbortSignal.timeout(300_000),
                            });
                            blocks = result.blocks;
                            const modCount = countStructuredReviewChanges(result);
                            if (modCount > 0) { blocksModifiedByTools = true; if (sessionId) snapshotVersion(sessionId, blocks, intentMessage || message || ''); }
                            info(`[single-loop correct_references] ${modCount} referencias ajustadas (${Date.now() - t0}ms)`);
                            return [
                                `━━━ HERRAMIENTA: correct_references ━━━`,
                                `Resultado: ${modCount > 0 ? `${modCount} referencias ajustadas` : 'Sin cambios pendientes en referencias'}.`,
                                `Explicación: ${normalizeSpacing(result.explanation ?? 'Revisión completada.')}`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                        }

                        // ── audit_in_text_citations: run citation audit ──
                        if (call.name === 'audit_in_text_citations') {
                            const t0 = Date.now();
                            const result = await runCitationAuditWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInputForLoop,
                                userMessage: intentMessage,
                            });
                            const auditCounts = getCitationAuditCounts(result);
                            const auditLines = buildCitationAuditIssuePreview(result);
                            info(`[single-loop audit_in_text_citations] ${auditCounts.total} revisadas, ${auditCounts.unmatched} sin correspondencia (${Date.now() - t0}ms)`);

                            // Find last Reference index for actionable insert instructions
                            let lastRefIdx = -1;
                            if (Array.isArray(blocks)) {
                                for (let i = blocks.length - 1; i >= 0; i--) {
                                    if (blocks[i]?.type === 'Reference') { lastRefIdx = i; break; }
                                }
                            }

                            // Build issue details with block text extracted from document
                            const issueDetails: string[] = [];
                            if (result?.issues && Array.isArray(result.issues)) {
                                for (const issue of result.issues.slice(0, 10)) {
                                    const item = issue && typeof issue === 'object' ? issue as Record<string, unknown> : {};
                                    const citationText = typeof item.citationText === 'string' ? item.citationText : '';
                                    const blockIndex = typeof item.blockIndex === 'number' ? item.blockIndex : -1;
                                    const reason = typeof item.reason === 'string' ? item.reason : '';
                                    if (!citationText && blockIndex < 0) continue;
                                    // Read the actual block text from the document for context
                                    let blockText = '';
                                    if (blockIndex >= 0 && Array.isArray(blocks) && blockIndex < blocks.length) {
                                        const blk = blocks[blockIndex];
                                        blockText = typeof blk?.text === 'string' ? blk.text.slice(0, 300) : '';
                                    }
                                    issueDetails.push(
                                        `[CITA HUÉRFANA #${issueDetails.length + 1}]`,
                                        `  Cita: "${citationText}"`,
                                        `  Bloque ${blockIndex}${blockText ? ' — Contexto: "' + blockText + '"' : ''}`,
                                        reason ? `  Problema: ${reason}` : '',
                                    );
                                }
                            }

                            const lines = [
                                `━━━ HERRAMIENTA: audit_in_text_citations ━━━`,
                                `Resultado: ${auditCounts.total} citas revisadas, ${auditCounts.unmatched} sin correspondencia, ${auditCounts.issues} problemas.`,
                                auditLines.length > 0 ? `Pendientes detectados:\n${auditLines.join('\n')}` : '',
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].filter(Boolean);
                            // Si hay problemas detectados, forzar accion inmediata
                            if (auditCounts.unmatched > 0 || auditCounts.issues > 0) {
                                lines.push(
                                    '',
                                    `⚠️ ACCION REQUERIDA: ${auditCounts.unmatched} citas huérfanas (sin referencia).`,
                                    '',
                                    'NO uses grep_search ni search_document para buscar estas citas — la auditoría YA las encontró.',
                                    'NO uses read_blocks para leer los bloques — el contexto YA está extraído arriba.',
                                    '',
                                    'HAZ ESTO AHORA (en este orden, sin rondas intermedias de inspección):',
                                );
                                if (issueDetails.length > 0) {
                                    lines.push('', 'CITAS HUÉRFANAS CON CONTEXTO DEL DOCUMENTO:', ...issueDetails);
                                }
                                lines.push(
                                    '',
                                    `Índice del último bloque Reference en el documento: ${lastRefIdx >= 0 ? lastRefIdx : 'NO ENCONTRADO'}`,
                                    '',
                                    'PASO 1: Busca CADA fuente huérfana en internet con web_search (una búsqueda por fuente, agrupadas si es posible).',
                                    `PASO 2: Usa edit_document para añadir las referencias. Formato EXACTO:`,
                                    '```',
                                    '{',
                                    '  "ops": [',
                                    `    {"op":"insert","after":${lastRefIdx >= 0 ? lastRefIdx : '<ULTIMO_INDICE_REFERENCE>'},"block":{"type":"Reference","text":"<referencia APA 7 completa>"}}`,
                                    '  ]',
                                    '}',
                                    '```',
                                    'Si añades varias referencias, cada una after: el índice anterior + 1, y usa "ops_are_sequential":true.',
                                    '',
                                    'NO investigues más el documento. La auditoría ya terminó. AHORA: web_search → edit_document → finalizar.',
                                );
                            }
                            return lines.join('\n');
                        }

                        // ── enforce_parenthetical_citations ──
                        if (call.name === 'enforce_parenthetical_citations') {
                            const t0ep = Date.now();
                            const result = enforceParentheticalInTextCitations(blocks ?? []);
                            blocks = result.blocks;
                            const modCount = result.modifiedBlocks ?? 0;
                            const citCount = result.modifiedCitations ?? 0;
                            if (modCount > 0) { blocksModifiedByTools = true; }
                            info(`[loop enforce_parenthetical_citations] ${modCount} bloques ajustados, ${citCount} citas normalizadas (${Date.now() - t0ep}ms)`);
                            return [
                                `━━━ HERRAMIENTA: enforce_parenthetical_citations ━━━`,
                                `Resultado: ${modCount > 0 ? `${modCount} bloques ajustados a formato parentético` : 'Citas ya estaban en formato parentético APA 7'}.`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                        }

                        // ── find_unused_references ──
                        if (call.name === 'find_unused_references') {
                            const result = findUnusedReferences(blocks ?? []);
                            const shouldDelete = call.args?.delete_unused === true;
                            let deletedCount = 0;
                            if (shouldDelete && result.unusedReferences.length > 0 && Array.isArray(blocks)) {
                                const sortedDesc = [...result.unusedReferences].sort((a, b) => b.blockIndex - a.blockIndex);
                                for (const ref of sortedDesc) {
                                    if (ref.blockIndex >= 0 && ref.blockIndex < blocks!.length && blocks![ref.blockIndex]?.type === 'Reference') {
                                        blocks!.splice(ref.blockIndex, 1);
                                        deletedCount++;
                                    }
                                }
                            }
                            // Recalcular el índice del último Reference después de eliminaciones
                            let lastRefIdxAfter = -1;
                            if (Array.isArray(blocks)) {
                                for (let i = blocks.length - 1; i >= 0; i--) {
                                    if (blocks[i]?.type === 'Reference') { lastRefIdxAfter = i; break; }
                                }
                            }
                            const unusedLines = result.unusedReferences.length > 0
                                ? deletedCount > 0
                                    ? `Referencias eliminadas:\n${result.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year}) — "${r.referenceText}"`).join('\n')}`
                                    : `Referencias sin uso (no eliminadas):\n${result.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year}) — "${r.referenceText}"`).join('\n')}`
                                : 'Todas las referencias estan citadas en el texto.';
                            furSummary = {
                                deletedCount,
                                total: result.totalReferences,
                                details: result.unusedReferences.map(r => `Bloque ${r.blockIndex}: ${r.author} (${r.year}) — "${r.referenceText}"`),
                            };
                            return [
                                `━━━ HERRAMIENTA: find_unused_references ━━━`,
                                `Resultado: ${result.totalReferences} referencias totales, ${result.unusedReferences.length} sin citas en el texto.`,
                                deletedCount > 0 ? `Acción: ${deletedCount} referencia(s) eliminada(s) automáticamente.` : '',
                                unusedLines,
                                `Último índice Reference tras limpieza: ${lastRefIdxAfter >= 0 ? lastRefIdxAfter : 'sin referencias'}.`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].filter(Boolean).join('\n');
                        }

                        // ── fix_merged_words: corregir palabras pegadas con GPT-4.1 via GitHub Copilot ──
                        if (call.name === 'fix_merged_words') {
                            const t0 = Date.now();
                            const from = typeof call.args?.from === 'number' ? call.args.from : -1;
                            const to = typeof call.args?.to === 'number' ? call.args.to : from;
                            if (from < 0 || from >= (blocks?.length ?? 0)) {
                                return `Error: Índice de bloque inválido: ${from}. El documento tiene ${blocks?.length ?? 0} bloques.`;
                            }
                            const endIdx = Math.min(to, (blocks?.length ?? 1) - 1);
                            const targetBlocks: Array<{ index: number; type: string; text: string }> = [];
                            for (let i = from; i <= endIdx; i++) {
                                const block = blocks![i];
                                if (block && typeof block.text === 'string') {
                                    targetBlocks.push({ index: i, type: block.type ?? 'unknown', text: block.text });
                                }
                            }
                            if (targetBlocks.length === 0) {
                                return `Error: No se encontraron bloques con texto entre los índices ${from} y ${endIdx}.`;
                            }

                            let fixResult: MergedWordsFixResult;
                            try {
                                fixResult = await fixMergedWordsWithCopilot({
                                    blocks: targetBlocks,
                                    providerConfig: llmToolProviderInputForLoop as any,
                                    signal: AbortSignal.timeout(60_000),
                                });
                            } catch (err: any) {
                                warn(`[single-loop fix_merged_words] Error: ${err?.message ?? String(err)}`);
                                return `Error al corregir palabras pegadas: ${err?.message ?? String(err)}`;
                            }

                            // Apply corrections to blocks in RAM
                            let appliedCount = 0;
                            const changesSummary: string[] = [];
                            for (const fix of fixResult.blocks) {
                                const block = blocks![fix.blockIndex];
                                if (block && typeof block.text === 'string' && fix.correctedText !== block.text) {
                                    block.text = fix.correctedText;
                                    appliedCount++;
                                    for (const change of fix.changes) {
                                        changesSummary.push(`"${change.before}" → "${change.after}"`);
                                    }
                                }
                            }

                            if (appliedCount > 0) { blocksModifiedByTools = true; if (sessionId) snapshotVersion(sessionId, blocks!, intentMessage || message || ''); }
                            info(`[single-loop fix_merged_words] ${appliedCount} bloques corregidos, ${changesSummary.length} palabras separadas (${Date.now() - t0}ms)`);
                            return [
                                `━━━ HERRAMIENTA: fix_merged_words ━━━`,
                                `Resultado: ${appliedCount > 0 ? `${appliedCount} bloque(s) corregido(s) con ${changesSummary.length} palabra(s) separada(s)` : 'No se detectaron palabras pegadas en los bloques indicados.'}`,
                                changesSummary.length > 0 ? `Cambios:\n${changesSummary.map(c => `  - ${c}`).join('\n')}` : '',
                                fixResult.explanation ? `Explicación: ${fixResult.explanation}` : '',
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].filter(Boolean).join('\n');
                        }

                        // ── Delegate everything else to executeTool ──
                        return executeTool(
                            call, blocks!, effectiveApiKey,
                            webSearchPrimaryModel as WebSearchModelId | undefined,
                            send, intentMessage, docTitle, chain, disableEnrichment,
                            {
                                provider,
                                codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled),
                                sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                                webSearchBackend: webSearchBackend === 'zai' ? 'zai' : 'auto',
                                zaiApiKey: typeof bodyApiKey === 'string' ? bodyApiKey : undefined,
                            },
                        );
                    };

                    // Thinking budget
                    const THINKING_BUDGET_MAP: Record<string, number> = {
                        trivial: 0, simple: 4096, moderate: 8192, complex: 16384,
                    };
                    const thinkingBudgetForLoop = THINKING_BUDGET_MAP[complexity] ?? 4096;

                    // ── Run the single LLM loop ──
                    const loopResult = await runEditLoop({
                        systemPrompt,
                        messages: editorMessages,
                        tools: allToolDeclarations,
                        llmProvider: llmProviderForLoop,
                        llmOptions: {
                            thinkingBudget: thinkingBudgetForLoop,
                            images: chatImages,
                            includeThoughts: provider !== 'openai-codex',
                            // Ensure the model has enough budget for both reasoning AND response output.
                            // Without this, chain-of-thought models exhaust the 8K default on thinking alone.
                            maxOutputTokens: 384_000,
                        },
                        blocks: blocks!,
                        maxLoops: dynamicMaxLoops,
                        send,
                        executeTool: boundExecuteTool,
                        mode: loopMode,
                        reviewOnly,
                        planOnly,
                    });

                    info(`[single-loop] exit=${loopResult.exitReason} loops=${loopResult.loopCount} toolCalls=${loopResult.toolCalls.map(tc => tc.name).join(',') || 'none'}`);

                    if (loopResult.blocksModifiedByTools) {
                        blocksModifiedByTools = true;
                    }
                    const loopCompletionWarnings: string[] = [];
                    if (loopResult.exitReason === 'max_loops') {
                        loopCompletionWarnings.push('Se alcanzo el limite de iteraciones antes de una finalizacion normal; trata la ejecucion como incompleta hasta verificar los puntos pendientes.');
                    }
                    if (loopResult.toolWarnings.length > 0) {
                        loopCompletionWarnings.push(`Advertencias de herramientas:\n${loopResult.toolWarnings.map(w => `- ${w}`).join('\n')}`);
                    }
                    const loopCompletionWarningSuffix = loopCompletionWarnings.length > 0
                        ? `\n\n⚠️ ${loopCompletionWarnings.join('\n\n')}`
                        : '';

                    // ── Parse the final response ──
                    const finalText = loopResult.text;
                    const SEP = '---JSON---';
                    const EXP_SEP = '---EXPLICACIÓN---';
                    const EXP_SEP_ASCII = '---EXPLICACION---';
                    const sepSpan = findSeparatorSpan(finalText, SEP);
                    const sepEndIdx = sepSpan?.end ?? -1;

                    let jsonRaw = '';
                    let explanationText = '';
                    if (sepEndIdx !== -1) {
                        const afterSep = finalText.slice(sepEndIdx);
                        const expSepSpan = findSeparatorSpan(afterSep, EXP_SEP) ?? findSeparatorSpan(afterSep, EXP_SEP_ASCII);
                        if (expSepSpan) {
                            jsonRaw = afterSep.slice(0, expSepSpan.start).trim();
                            explanationText = afterSep.slice(expSepSpan.end).trim();
                        } else {
                            jsonRaw = afterSep.trim();
                        }
                    } else {
                        // No ---JSON--- found: check for ---EXPLICACIÓN--- without JSON (verification-only tasks)
                        const expSepSpan = findSeparatorSpan(finalText, EXP_SEP) ?? findSeparatorSpan(finalText, EXP_SEP_ASCII);
                        if (expSepSpan) {
                            explanationText = finalText.slice(expSepSpan.end).trim();
                        }
                    }

                    // Fix malformed markdown tables and LLM spacing errors before sending to client
                    if (explanationText) {
                        explanationText = fixMarkdownTablesInText(explanationText);
                        explanationText = normalizeSpacing(explanationText);
                        if (reviewOnly) explanationText = formatReviewReportForChat(explanationText);
                    }

                    // Strip markdown code fences
                    if (jsonRaw.toLowerCase().startsWith('```json')) jsonRaw = jsonRaw.slice(7).trim();
                    else if (jsonRaw.startsWith('```')) jsonRaw = jsonRaw.slice(3).trim();
                    if (jsonRaw.endsWith('```')) jsonRaw = jsonRaw.slice(0, -3).trim();
                    let jStart = jsonRaw.indexOf('{');
                    let jEnd = jsonRaw.lastIndexOf('}');

                    // Fallback: try to find JSON directly in the text
                    if ((sepEndIdx === -1 || jStart === -1 || jEnd === -1) && hasDocument) {
                        const bufferJsonStart = finalText.indexOf('{');
                        const bufferJsonEnd = finalText.lastIndexOf('}');
                        if (bufferJsonStart !== -1 && bufferJsonEnd > bufferJsonStart) {
                            const candidate = finalText.slice(bufferJsonStart, bufferJsonEnd + 1);
                            try {
                                const fallbackParsed = JSON.parse(jsonrepair(sanitizeJsonControlChars(candidate)));
                                if (fallbackParsed && (Array.isArray(fallbackParsed.ops) || fallbackParsed.blocks !== undefined)) {
                                    jsonRaw = candidate;
                                    jStart = jsonRaw.indexOf('{');
                                    jEnd = jsonRaw.lastIndexOf('}');
                                    if (!explanationText) {
                                        explanationText = [
                                            finalText.slice(0, bufferJsonStart),
                                            finalText.slice(bufferJsonEnd + 1),
                                        ].join('\n').replace(/```(?:json)?\s*```/gi, '').trim();
                                    }
                                }
                            } catch { /* not valid JSON */ }
                        }
                    }

                    if (jStart !== -1 && jEnd !== -1 && jsonRaw) {
                        let parsed: any;
                        try {
                            const jsonToParse = extractJsonObject(jsonRaw);
                            parsed = robustJsonParse(jsonToParse, jsonrepair);
                        } catch (parseErr: any) {
                            warn(`[single-loop] JSON parse error: ${parseErr.message}`);
                            // Fallback: if tools already modified blocks, return them; otherwise null
                            const fallbackBlocks = blocksModifiedByTools ? blocks! : null;
                            await send({
                                blocks: fallbackBlocks ? normalizeBlocksSpacing(fallbackBlocks) : null,
                                explanation: (explanationText || finalText.trim() || 'El modelo generó una respuesta que no se pudo interpretar. Revisa los logs para más detalles.')
                                    + (fallbackBlocks ? '\n\n⚠️ Se devolvieron los bloques modificados por las herramientas; la respuesta textual del modelo falló.' : ''),
                            });
                            return;
                        }

                        let explanation = (reviewOnly
                            ? formatReviewReportForChat(normalizeSpacing(fixMarkdownTablesInText((explanationText || parsed.explanation || 'Hecho.').trim())))
                            : normalizeSpacing(fixMarkdownTablesInText((explanationText || parsed.explanation || 'Hecho.').trim())))
                            + loopCompletionWarningSuffix;
                        explanation = appendUnusedReferencesDetails(explanation, furSummary);
                        if (loopCompletionWarnings.length > 0) {
                            explanation = [
                                '**Ejecución parcial con advertencias.**',
                                '',
                                'No todos los cambios solicitados quedaron verificados o aplicados. Revisa los pendientes antes de considerar la tarea completada.',
                                '',
                                explanation,
                            ].join('\n');
                        }

                        // Emit memory_set if declared
                        if (Array.isArray(parsed.memory_set) && parsed.memory_set.length > 0) {
                            await send({ memory_set: parsed.memory_set });
                        }

                        // Emit selected_skill if declared
                        const aiSkill: string | undefined = typeof parsed.selected_skill === 'string' && parsed.selected_skill.trim()
                            ? parsed.selected_skill.trim() : undefined;
                        if (aiSkill) {
                            const skillRouteStep = addStep(chain, {
                                phase: 'skill_route',
                                label: aiSkill.replace(/_/g, ' '),
                                detail: '',
                                toolName: aiSkill,
                                outcome: 'ok',
                            });
                            await send({ reasoning_step: { ...skillRouteStep, stepIndex: 500 } });
                        }

                        let finalBlocks: any[] | null = null;
                        let opsWarnings: string[] = [];
                        let appliedOpsCount = 0;

                        if (Array.isArray(parsed.ops) && parsed.ops.length > 0 && !sectionInfo) {
                            const riskyRewrite = detectRiskyDeleteInsertRewrite(parsed.ops);
                            if (riskyRewrite) {
                                opsWarnings.push(riskyRewrite);
                            } else {
                            // Snapshot before applying ops
                            if (sessionId && Array.isArray(blocks) && blocks.length > 0) {
                                snapshotVersion(sessionId, blocks, intentMessage || message || '');
                            }
                            const opsResult = applyOps(blocks, parsed.ops, parsed.ops_are_sequential === true);
                            finalBlocks = opsResult.blocks;
                            opsWarnings = opsResult.warnings;
                            appliedOpsCount = opsResult.appliedCount ?? 0;
                            if (opsWarnings.length > 0) {
                                warn(`[single-loop] ops warnings: ${opsWarnings.join('; ')}`);
                            }
                            }
                        } else if (parsed.blocks !== undefined) {
                            finalBlocks = parsed.blocks;
                        } else if (hasDocument && (blocksModifiedByTools || reviewOnly)) {
                            // No changes declared (or ops=[], already applied via tool calls) — keep in-RAM blocks
                            finalBlocks = blocks!;
                        }

                        // noEditsApplied: only fires when the model produced ZERO edit signal.
                        // If parsed.ops is an array (even empty []) the model explicitly declared
                        // its intent (e.g. "no changes needed") — that is NOT a failure.
                        const noEditsApplied = !reviewOnly
                            && hasDocument
                            && taskType !== 'general_query'
                            && !blocksModifiedByTools
                            && appliedOpsCount === 0
                            && !Array.isArray(parsed.ops)      // ops:[] = explicit "no changes"
                            && !Array.isArray(parsed.blocks);
                        if (noEditsApplied) {
                            finalBlocks = null;
                            explanation = [
                                '**Ejecucion incompleta.**',
                                '',
                                'El modelo no aplico cambios al documento: no llamo una herramienta de edicion ni emitio operaciones ejecutables.',
                                '',
                                'No se modifico el documento. Reintenta la solicitud o acota el cambio para que pueda aplicarse con operaciones concretas.',
                            ].join('\n');
                            loopCompletionWarnings.push('El cierre afirmaba una edicion sin operaciones aplicadas.');
                        }

                        const doneStep = addStep(chain, {
                            phase: 'reflect',
                            label: loopCompletionWarnings.length > 0 ? 'Completado con advertencias' : 'Completado',
                            detail: 'Respuesta generada con single-LLM-loop',
                            outcome: loopCompletionWarnings.length > 0 ? 'failed' : 'ok',
                        });
                        await send({ reasoning_step: { ...doneStep, stepIndex: 9000 + loopCount } });

                        const warningsSuffix = opsWarnings.length > 0
                            ? '\n\n⚠️ Ops no aplicadas. Si son correcciones de citas, referencias o palabras pegadas, usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words). Si es otro cambio, verifica el texto exacto con read_blocks:\n' + opsWarnings.map((w: string) => `- ${w}`).join('\n')
                            : '';

                        // Propagate the model explicit no_changes_needed declaration so the
                        // frontend can adapt the plan-approval buttons accordingly.
                        if (parsed.no_changes_needed === true) {
                            await send({ plan_no_changes: true });
                        }

                        await send({
                            blocks: finalBlocks ? normalizeBlocksSpacing(finalBlocks) : null,
                            explanation: explanation + warningsSuffix,
                            ...(Array.isArray(parsed.resolved_comment_ids) && parsed.resolved_comment_ids.length > 0
                                ? { resolvedCommentIds: parsed.resolved_comment_ids } : {}),
                            ...(Array.isArray(parsed.new_comments) && parsed.new_comments.length > 0
                                ? { newComments: parsed.new_comments } : {}),
                            ...(Array.isArray(parsed.edited_comments) && parsed.edited_comments.length > 0
                                ? { editedComments: parsed.edited_comments } : {}),
                        });

                        return;
                    }

                    // No JSON found — send as plain text (but preserve tool-modified blocks)
                    const plainTextWithoutEditsInDocumentTask = !reviewOnly
                        && Array.isArray(blocks)
                        && blocks.length > 0
                        && !blocksModifiedByTools;
                    const doneStep2 = addStep(chain, {
                        phase: 'reflect',
                        label: plainTextWithoutEditsInDocumentTask ? 'Incompleto' : 'Completado',
                        detail: plainTextWithoutEditsInDocumentTask
                            ? 'Respuesta en texto plano sin cambios aplicados'
                            : 'Respuesta en texto plano',
                        outcome: plainTextWithoutEditsInDocumentTask ? 'failed' : 'ok',
                    });
                    await send({ reasoning_step: doneStep2 });
                    const plainExplanation = (reviewOnly
                        ? formatReviewReportForChat(normalizeSpacing(fixMarkdownTablesInText(explanationText || finalText.trim())))
                        : normalizeSpacing(fixMarkdownTablesInText(explanationText || finalText.trim())))
                        + loopCompletionWarningSuffix;
                    const plainExplanationWithUnusedReferences = appendUnusedReferencesDetails(plainExplanation, furSummary);
                    const fallbackBlocks = blocksModifiedByTools ? blocks! : null;
                    const noJsonExplanation = plainTextWithoutEditsInDocumentTask
                        ? [
                            '**Ejecucion incompleta.**',
                            '',
                            'El modelo termino en texto plano sin emitir operaciones ni aplicar cambios al documento.',
                            '',
                            plainExplanationWithUnusedReferences || 'No se aplicaron cambios.',
                        ].join('\n')
                        : plainExplanationWithUnusedReferences || 'El modelo investigo pero no genero una respuesta textual. Revisa los logs para mas detalles.'
                        + (fallbackBlocks && !plainExplanationWithUnusedReferences ? '\n\nSe devolvieron los bloques modificados por las herramientas; el texto del modelo llego vacio.' : '');
                    await send({
                        blocks: fallbackBlocks ? normalizeBlocksSpacing(fallbackBlocks) : null,
                        explanation: noJsonExplanation,
                    });
                    if (!plainExplanation) {
                        warn('[single-loop] Final text is empty — LLM may have hit token limit or generated an empty response');
                    }
                    return;
                } catch (loopErr: any) {
                    warn(`[single-loop] Error in new path: ${loopErr?.message ?? String(loopErr)}. Falling back to old path.`);
                    // Fall through to old path below
                }
            }
            // ── END NEW PATH ──────────────────────────────────────────────────────────────────

            while (loopCount < dynamicMaxLoops) {
                // Señal de progreso del loop: inyectar estado acumulado en el contexto del planner
                // Inspirado en Cline's noToolsUsed() feedback loop — el LLM siempre sabe en qué ronda está
                const readRangesNote = documentReadRanges.size > 0
                    ? ` Rangos ya leídos: ${Array.from(documentReadRanges).join(', ')}.`
                    : '';
                const pendingEditNote = cumulativePlannerOps.length === 0 && !executedToolNames.includes('edit_document') && executedToolNames.some(n => ['verify_reference_content_APA7', 'fetch_batch_references', 'web_fetch'].includes(n))
                    ? ' ⚠️ ATENCIÓN: ya leíste contenido de URLs pero aún NO has llamado edit_document. DEBES llamar edit_document en esta ronda para aplicar las correcciones encontradas. No pasar a generación sin haber aplicado los cambios.'
                    : '';
                const nextRefNote = recommendedNextReferenceIndex > 0
                    ? ` Si usas verify_reference_content_APA7, TU PRÓXIMO startIndex OBLIGATORIO es ${recommendedNextReferenceIndex}. NO repitas índices menores.`
                    : '';
                const loopProgressNote = loopCount > 0
                    ? `\n\n[ESTADO DEL BUCLE: ronda ${loopCount + 1}/${dynamicMaxLoops}. Contexto acumulado: ${toolContextStr.length} chars. Herramientas ya usadas: ${executedToolNames.join(', ') || 'ninguna'}.${readRangesNote}${pendingEditNote}${nextRefNote} Si ya aplicaste todos los cambios con edit_document Y terminaste de procesar TODAS las URLs/iteraciones necesarias, NO llames más herramientas — pasa a generación. De lo contrario, continúa con el siguiente lote.]`
                    : '';
                const plannerToolContext = guardAggregateToolContext(toolContextStr + loopProgressNote, 'planner');
                const plannedToolCalls = await planToolCalls(intentMessage, (selectionContext as { selectedText?: string } | null)?.selectedText ?? '', docTitle, {
                    provider,
                    apiKey: effectiveApiKey,
                    zaiApiKey: provider === 'zai' ? (bodyApiKey as string | undefined) : undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    memoryContext,
                    claudeCodePath: claudeCodePath as string | undefined,
                    claudeCodeModel: claudeCodeModel as string | undefined,
                    zaiModels,
                    executedTools: executedToolNames,
                    docHeadings,
                    blockCount: blocks?.length,
                    codexToken,
                    codexModel,
                    codexReasoningEffort,
                    codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled),
                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                    codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                    disableEnrichment,
                    skills: loadedSkills,
                    ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                    ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                    deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
                    deepseekApiKey: provider === 'deepseek' ? (bodyApiKey as string | undefined) : undefined,
                    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                    history: recentHistory.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
                }, plannerToolContext);


                const currentToolCalls = await reconcileToolPlanWithAi({
                    message: intentMessage,
                    plannedCalls: plannedToolCalls,
                    hasReferenceBlocks: Array.isArray(blocks) && blocks.some((block: any) => block?.type === 'Reference'),
                    hasDocument,
                    editScope,
                    availableToolNames: availablePlannerToolNames,
                    callModel: callModelForSummary,
                });
                // Filtrar herramientas ya ejecutadas — las repetibles solo se reejecutan con firma distinta
                // edit_document es siempre repetible: el planificador debe poder llamarla en cada lote
                const repeatable = new Set(['web_search', 'search_document', 'read_blocks', 'list_document_versions', 'read_version_blocks', 'edit_document', 'verify_reference_content_APA7', 'fetch_batch_references']);
                let callsToRun = (currentToolCalls ?? []).filter(c => {
                    if (!repeatable.has(c.name)) return !executedToolNames.includes(c.name);
                    return !executedToolKeys.has(buildToolExecutionKey(c));
                });
                // Evitar lotes duplicados de fetch/verify de referencias ya cubiertas
                callsToRun = trimCoveredReferenceRangeCallsForTest(callsToRun, referenceCount, fetchedReferenceEndIndex);
                callsToRun = dedupeSameRoundToolCallsForTest(callsToRun);
                // Solo filtrar correct_references/correct_in_text_citations si no hay auditoria
                // (ni actual ni ya ejecutada) que las respalde
                const hasAuditThisRound = callsToRun.some(c => c.name === 'audit_in_text_citations')
                    || (currentToolCalls ?? []).some(c => c.name === 'audit_in_text_citations');
                const auditAlreadyRan = auditInTextCitationRequested && citationAuditResult;
                if (!hasAuditThisRound && !auditAlreadyRan) {
                    callsToRun = callsToRun.filter(c => c.name !== 'correct_references' && c.name !== 'correct_in_text_citations');
                }
                // Solo activar flags para herramientas que NO fueron filtradas
                if (callsToRun.some(call => call.name === 'correct_references')) {
                    referenceCorrectionRequested = true;
                }
                if (callsToRun.some(call => call.name === 'correct_in_text_citations' || call.name === 'audit_in_text_citations')) {
                    inTextCitationValidationRequested = true;
                }
                if (callsToRun.some(call => call.name === 'correct_in_text_citations')) {
                    correctInTextCitationRequested = true;
                }
                if ((currentToolCalls ?? []).some(call => call.name === 'audit_in_text_citations')) {
                    auditInTextCitationRequested = true;
                }

                // Patrón Cline: si el planner planificó search_document y read_blocks en la misma ronda,
                // descartar los read_blocks — el próximo loop tendrá el resultado del search y podrá
                // planificar el rango correcto en lugar de hacer un scan lineal ciego.
                const hasSearchDoc = callsToRun.some(c => c.name === 'search_document');
                if (hasSearchDoc && callsToRun.some(c => c.name === 'read_blocks')) {
                    callsToRun = callsToRun.filter(c => c.name !== 'read_blocks');
                    info('[loop] Descartando read_blocks de la misma ronda que search_document — se re-planificarán con el índice exacto');
                }

                // Guard: impedir consulta de referencias en paralelo a búsqueda en el mismo turno
                const hasGrepSearch = callsToRun.some(c => c.name === 'grep_search');
                if (hasGrepSearch && callsToRun.some(c => c.name === 'verify_reference_content_APA7')) {
                    callsToRun = callsToRun.filter(c => c.name !== 'verify_reference_content_APA7');
                    info('[loop] Pospuesto verify_reference_content_APA7 para evitar adivinanza de índices');
                    toolContextStr += '\n\n[SISTEMA]: Se ejecutó grep_search pero se descartó tu llamada a verify_reference_content_APA7 en esta ronda. Debes analizar primero los resultados de la búsqueda para obtener el número de índice y luego llamarlo.\n\n';
                }

                // Descartar read_blocks cuyos índices ya fueron leídos con JSON completo
                // (por search_document auto-full_json o read_blocks previos)
                callsToRun = callsToRun.filter(c => {
                    if (c.name !== 'read_blocks' || fetchedBlockIndices.size === 0) return true;
                    const from = Number(c.args?.from ?? 0);
                    const to = Number(c.args?.to ?? from);
                    // Si todos los índices del rango ya están en caché, descartar
                    const allCovered = Array.from({ length: to - from + 1 }, (_, i) => from + i)
                        .every(i => fetchedBlockIndices.has(i));
                    if (allCovered) info(`[loop] Descartando read_blocks(${from}-${to}) — todos los índices ya leídos`);
                    return !allCovered;
                });

                const citationToolNames = new Set(['correct_in_text_citations', 'audit_in_text_citations', 'enforce_parenthetical_citations']);
                const hasReferenceBatchThisRound = callsToRun.some(call => call.name === 'fetch_batch_references');
                if (
                    referenceCount > 0
                    && fetchedReferenceEndIndex > 0
                    && fetchedReferenceEndIndex < referenceCount
                    && !hasReferenceBatchThisRound
                    && availablePlannerToolNames.has('fetch_batch_references')
                ) {
                    // Fix #1: Usar una query neutra de verificación APA 7 en lugar del mensaje
                    // crudo del usuario. El mensaje puede ser una instrucción meta (ej. "Verifica
                    // que toda la info aqui citada...") que no sirve como criterio de extracción
                    // de pasajes relevantes. Una query corta y específica produce mejores pasajes.
                    callsToRun.push({
                        name: 'fetch_batch_references',
                        args: { startIndex: fetchedReferenceEndIndex, limit: 10 },
                    });
                }

                const plannedReferenceFetchEnd = Math.max(
                    fetchedReferenceEndIndex,
                    ...callsToRun
                        .map(call => getFetchBatchEndIndex(call, referenceCount))
                        .filter((value): value is number => typeof value === 'number'),
                );
                const referenceBatchWorkActive = referenceCount > 0 && (fetchedReferenceEndIndex > 0 || callsToRun.some(call => call.name === 'fetch_batch_references'));
                const referenceBatchesCompleteAfterRound = !referenceBatchWorkActive || plannedReferenceFetchEnd >= referenceCount;
                if (referenceBatchWorkActive && !referenceBatchesCompleteAfterRound) {
                    if (callsToRun.some(call => call.name === 'correct_references' || citationToolNames.has(call.name))) {
                        info(`[loop] Posponiendo correcciones finales hasta completar lotes de referencias (${plannedReferenceFetchEnd}/${referenceCount})`);
                    }
                    callsToRun = callsToRun.filter(call =>
                        call.name !== 'correct_references'
                        && !citationToolNames.has(call.name)
                        && !call.name.startsWith('skill_')
                    );
                }

                if (
                    referenceCorrectionRequested
                    && referenceBatchWorkActive
                    && fetchedReferenceEndIndex >= referenceCount
                    && !referenceCorrectionResult
                    && availablePlannerToolNames.has('correct_references')
                    && !callsToRun.some(call => call.name === 'correct_references')
                    && !executedToolNames.includes('correct_references')
                ) {
                    callsToRun.push({ name: 'correct_references', args: {} });
                }

                if (inTextCitationValidationRequested) {
                    const referenceCorrectionPending = referenceCorrectionRequested && !referenceCorrectionResult;
                    if (referenceCorrectionPending) {
                        callsToRun = callsToRun.filter(call => !citationToolNames.has(call.name));
                    } else {
                        // Sin correccion de referencias pendiente (ya ejecutada o no solicitada):
                        // asegurar que las herramientas de citas esten presentes si se necesitan
                        const auditHasIssues = citationAuditResult && (
                            (citationAuditResult.unmatchedCitations ?? 0) > 0 ||
                            (citationAuditResult.issues?.length ?? 0) > 0
                        );
                        // Si la auditoria encontro issues, forzar correccion aunque el planner
                        // no la haya incluido originalmente
                        const forceCorrection = auditHasIssues && !citationCorrectionResult;
                        if (
                            (correctInTextCitationRequested || forceCorrection)
                            && availablePlannerToolNames.has('correct_in_text_citations')
                            && !executedToolNames.includes('correct_in_text_citations')
                            && !callsToRun.some(call => call.name === 'correct_in_text_citations')
                        ) {
                            callsToRun.push({ name: 'correct_in_text_citations', args: {} });
                            if (forceCorrection) {
                                correctInTextCitationRequested = true;
                                info('[loop] Auditoria encontro issues — agregando correct_in_text_citations');
                            }
                        }
                        if (
                            auditInTextCitationRequested
                            && availablePlannerToolNames.has('audit_in_text_citations')
                            && !executedToolNames.includes('audit_in_text_citations')
                            && !callsToRun.some(call => call.name === 'audit_in_text_citations')
                        ) {
                            callsToRun.push({ name: 'audit_in_text_citations', args: {} });
                        }
                    }
                }

                const toolOrder = new Map<string, number>([
                    ['web_search', 10],
                    ['audit_all_links', 20],
                    ['check_link_connectivity', 20],
                    ['fetch_batch_references', 30],
                    ['verify_reference_content_APA7', 30],
                    ['correct_references', 40],
                    ['correct_in_text_citations', 50],
                    ['audit_in_text_citations', 60],
                ]);
                callsToRun.sort((a, b) => (toolOrder.get(a.name) ?? 100) - (toolOrder.get(b.name) ?? 100));
                const beforeDroppingEmptyEdits = callsToRun.length;
                callsToRun = callsToRun.filter(hasRunnableEditOps);
                if (callsToRun.length !== beforeDroppingEmptyEdits) {
                    info('[loop] Descartando edit_document sin ops ejecutables');
                }

                // Filtro estructural: NO ejecutar plan_long_form_writing si hay búsqueda web o lectura de documento pendiente
                const dataGatheringTools = new Set(['web_search', 'read_blocks', 'grep_search', 'search_document', 'fetch_batch_references']);
                const isGatheringData = callsToRun.some(c => dataGatheringTools.has(c.name));

                if (isGatheringData) {
                    const longFormIndex = callsToRun.findIndex(c => c.name === 'plan_long_form_writing');
                    if (longFormIndex !== -1) {
                        callsToRun.splice(longFormIndex, 1);
                        info(`[longform] Removiendo plan_long_form_writing del turno actual porque hay recopilación de datos activa.`);
                        toolContextStr += `\n\n[SISTEMA]: La herramienta plan_long_form_writing fue bloqueada temporalmente en este turno para asegurar que termines la investigación primero. Continúa con web_search o read_blocks.\n`;
                    }
                } else if (!longFormToolApplied && aiLongFormPlan && !callsToRun.some(call => call.name === 'plan_long_form_writing')) {
                    callsToRun = [
                        ...callsToRun,
                        {
                            name: 'plan_long_form_writing',
                            args: {
                                pages: aiLongFormPlan.pages,
                                topic: docTitle || intentMessage,
                            },
                        },
                    ];
                }
                info(`[loop] ${loopCount + 1}/${dynamicMaxLoops} final tools: [${callsToRun.map(c => c.name).join(', ') || 'none'}]`);

                if (callsToRun.length === 0) {
                        if (loopCount === 0) {
                            const hint = await buildNoToolsRetryHintWithAi({
                                message: intentMessage,
                                hasDocument,
                                blockCount: blocks?.length,
                                availableToolNames: availablePlannerToolNames,
                                callModel: callModelForSummary,
                            });
                            if (hint) {
                                const retriedCalls = await planToolCalls(intentMessage, (selectionContext as { selectedText?: string } | null)?.selectedText ?? '', docTitle, {
                                    provider,
                                    apiKey: effectiveApiKey,
                                    zaiApiKey: provider === 'zai' ? (bodyApiKey as string | undefined) : undefined,
                                    githubToken: githubToken as string | undefined,
                                    copilotModel: copilotModel as string | undefined,
                                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    memoryContext,
                                    claudeCodePath: claudeCodePath as string | undefined,
                                    claudeCodeModel: claudeCodeModel as string | undefined,
                                    zaiModels,
                                    executedTools: executedToolNames,
                                    docHeadings,
                                    blockCount: blocks?.length,
                                    codexToken,
                                    codexModel,
                                    codexReasoningEffort,
                                    codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled),
                                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                                    codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                                    skills: loadedSkills,
                                    ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                                    ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                                    deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
                                    deepseekApiKey: provider === 'deepseek' ? (bodyApiKey as string | undefined) : undefined,
                                    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                                }, guardAggregateToolContext(toolContextStr + hint, 'planner-retry'));
                                const reconciledRetry = await reconcileToolPlanWithAi({
                                    message: intentMessage,
                                    plannedCalls: retriedCalls,
                                    hasReferenceBlocks: Array.isArray(blocks) && blocks.some((block: any) => block?.type === 'Reference'),
                                    hasDocument,
                                    editScope,
                                    availableToolNames: availablePlannerToolNames,
                                    callModel: callModelForSummary,
                                });
                                const filteredRetry = (reconciledRetry ?? []).filter(c => {
                                    if (!repeatable.has(c.name)) return !executedToolNames.includes(c.name);
                                    return !executedToolKeys.has(buildToolExecutionKey(c));
                                });
                                if (filteredRetry.length > 0) {
                                    callsToRun = filteredRetry;
                                } else {
                                    const doneStep = addStep(chain, { phase: 'plan', label: 'Contexto listo', detail: '', outcome: 'ok' });
                                    await send({ reasoning_step: doneStep });
                                    loopExitReason = 'no_tools_after_retry';
                                    break;
                                }
                            } else {
                                const doneStep = addStep(chain, { phase: 'plan', label: 'Contexto listo', detail: '', outcome: 'ok' });
                                await send({ reasoning_step: doneStep });
                                loopExitReason = 'no_tools_after_hint';
                                break;
                            }
                        } else {
                            const doneStep = addStep(chain, { phase: 'plan', label: 'Contexto listo', detail: '', outcome: 'ok' });
                            await send({ reasoning_step: doneStep });
                            loopExitReason = 'no_tools_planned';
                            break;
                        }
                    }

                // Detección de bucles: inspeccionar callsToRun antes de ejecutar
                {
                    const loopCheck = detectLoopBeforeExecution(loopDetectionState, callsToRun);
                    if (loopCheck.level === 'critical') {
                        const loopWarnStep = addStep(chain, { phase: 'plan', label: 'Bucle detectado — generando respuesta', detail: loopCheck.message ?? '', outcome: 'partial' });
                        await send({ thought: loopCheck.message ?? 'Bucle detectado.', reasoning_step: loopWarnStep });
                        toolContextStr += `\n\n${loopCheck.message}`;
                        loopExitReason = 'loop_detected';
                        break;
                    }
                    if (loopCheck.level === 'warning') {
                        toolContextStr += `\n\n${loopCheck.message}`;
                    }
                }

                // Primera iteración: actualizar el plan de tarea con las herramientas reales que el planner eligió
                if (loopCount === 0) {
                    const plannedNames = callsToRun.map(c => c.name);
                    const visibleMaxLoops = callsToRun.every(call => call.name === 'edit_document')
                        ? loopCount + 1
                        : dynamicMaxLoops;
                    const updatedPlan = buildTaskPlanPayload(
                        taskType,
                        buildVisibleTaskSteps(taskType, complexity, plannedNames, [], editScope, hasDocument),
                        visibleMaxLoops,
                        [],
                    );
                    await send({ task_plan: updatedPlan });
                }

                // Emitir cada herramienta planificada como step pendiente antes de ejecutar
                // Genera label + detail para cada herramienta planificada
                // toolStepInfo y helpers se han movido a nivel de módulo
                const plannedSteps: Map<object, ReasoningStep> = new Map();
                for (const call of callsToRun) {
                    recordToolExecution(toolExecutionRecords, toolExecutionByKey, call, 'planned', loopCount + 1);
                    const { label, detail } = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
                    const ps = addStep(chain, { phase: 'execute', label, toolName: call.name, status: 'pending', detail });
                    await send({ reasoning_step: ps });
                    plannedSteps.set(call, ps);
                }
                let executedAny = false;

                // Helper para transicionar el step pre-emitido de pending → running → done
                const markStep = async (callRef: object, status: 'running' | 'completed') => {
                    const call = callRef as ToolCall;
                    recordToolExecution(toolExecutionRecords, toolExecutionByKey, call, status === 'running' ? 'running' : 'succeeded', loopCount + 1);
                    const ps = plannedSteps.get(callRef);
                    if (ps) await send({ reasoning_step: { ...ps, status, outcome: status === 'completed' ? 'ok' as const : undefined } });
                };
                const normalizedCodexNativeWebSearchMode: 'cached' | 'live' = codexNativeWebSearchMode === 'live' ? 'live' : 'cached';
                const llmToolProviderInput = {
                    provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    claudeCodePath: claudeCodePath as string | undefined,
                    claudeCodeModel: claudeCodeModel as string | undefined,
                    zaiModels,
                    codexToken: codexToken as string | undefined,
                    codexModel: codexModel as string | undefined,
                    codexReasoningEffort: codexReasoningEffort as string | undefined,
                    codexTextVerbosity: codexTextVerbosity as string | undefined,
                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                    codexNativeWebSearchMode: normalizedCodexNativeWebSearchMode,
                    codexNativeWebSearchAllowedDomains: Array.isArray(codexNativeWebSearchAllowedDomains) ? codexNativeWebSearchAllowedDomains.filter((item: unknown): item is string => typeof item === 'string') : undefined,
                    codexNativeWebSearchContextSize: (codexNativeWebSearchContextSize === 'low' || codexNativeWebSearchContextSize === 'medium' || codexNativeWebSearchContextSize === 'high') ? codexNativeWebSearchContextSize : undefined,
                    ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                    ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                };

                for (const call of callsToRun) {
                    try {
                        if (call.name === 'correct_in_text_citations') {
                            await markStep(call, 'running');
                            const citStep = addStep(chain, { phase: 'execute', label: 'Corrigiendo citas en el texto', detail: 'Revisando el formato APA 7 de las citas intratextuales', toolName: call.name });
                            await send({ status: 'reviewing_citations', reasoning_step: citStep });
                            const t0cit = Date.now();
                            citationCorrectionResult = await runCitationCorrectionWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInput,
                                userMessage: intentMessage,
                            });
                            blocks = citationCorrectionResult.blocks;
                            logToolCall(call.name, Date.now() - t0cit, citationCorrectionResult?.blocks?.length ?? 0, call.args);
                            const citModifiedCount = countStructuredReviewChanges(citationCorrectionResult);
                            toolContextStr += [
                                '',
                                `━━━ HERRAMIENTA: ${call.name} ━━━`,
                                `Resultado: ${citModifiedCount > 0 ? `${citModifiedCount} bloques con citas ajustados` : 'Sin cambios pendientes en citas intratextuales'}.`,
                                `Explicación: ${normalizeSpacing(citationCorrectionResult?.explanation ?? 'Revisión completada.')}`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            await markStep(call, 'completed');
                            continue;
                        }
                        if (call.name === 'enforce_parenthetical_citations') {
                            await markStep(call, 'running');
                            const parStep = addStep(chain, { phase: 'execute', label: 'Ajustando citas parentéticas', detail: 'Aplicando el formato (Autor, Año) según APA 7', toolName: call.name });
                            await send({ status: 'reviewing_citations', thought: 'Ajustando las citas intratextuales al formato parentético (Autor, Año)...', reasoning_step: parStep });
                            const t0par = Date.now();
                            parentheticalCitationResult = enforceParentheticalInTextCitations(blocks ?? []);
                            blocks = parentheticalCitationResult.blocks;
                            logToolCall(call.name, Date.now() - t0par, parentheticalCitationResult?.modifiedBlocks ?? 0, call.args);
                            const parModCount = parentheticalCitationResult?.modifiedBlocks ?? 0;
                            const parCitCount = parentheticalCitationResult?.modifiedCitations ?? 0;
                            info(`[loop enforce_parenthetical_citations] ${parModCount} bloques ajustados, ${parCitCount} citas normalizadas (${Date.now() - t0par}ms)`);
                            toolContextStr += [
                                '',
                                `━━━ HERRAMIENTA: ${call.name} ━━━`,
                                `Resultado: ${parModCount > 0 ? `${parModCount} bloques ajustados a formato parentético` : 'Citas ya estaban en formato parentético APA 7'}.`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            await markStep(call, 'completed');
                            continue;
                        }
                        if (call.name === 'audit_in_text_citations') {
                            await markStep(call, 'running');
                            const auditStep = addStep(chain, { phase: 'execute', label: 'Auditando consistencia de citas', detail: 'Revisando coherencia de todas las citas intratextuales', toolName: call.name });
                            await send({ status: 'auditing_citations', reasoning_step: auditStep });
                            const t0audit = Date.now();
                            citationAuditResult = await runCitationAuditWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInput,
                                userMessage: intentMessage,
                            });
                            logToolCall(call.name, Date.now() - t0audit, citationAuditResult?.explanation?.length ?? 0, call.args);
                            const auditCounts = getCitationAuditCounts(citationAuditResult);
                            const auditLines = buildCitationAuditIssuePreview(citationAuditResult);
                            toolContextStr += [
                                '',
                                `━━━ HERRAMIENTA: ${call.name} ━━━`,
                                `Resultado: ${auditCounts.total} citas revisadas, ${auditCounts.unmatched} sin correspondencia, ${auditCounts.issues} problemas.`,
                                auditLines.length > 0 ? `Pendientes detectados:\n${auditLines.join('\n')}` : '',
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].filter(Boolean).join('\n');
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            await markStep(call, 'completed');
                            continue;
                        }
                        if (call.name === 'find_unused_references') {
                            await markStep(call, 'running');
                            const furStep = addStep(chain, { phase: 'execute', label: 'Buscando referencias no citadas', detail: 'Detectando referencias sin uso en el texto', toolName: call.name });
                            await send({ status: 'auditing_citations', reasoning_step: furStep });
                            const t0fur = Date.now();
                            const furResult = findUnusedReferences(blocks ?? []);
                            const shouldFurDelete = call.args?.delete_unused === true;
                            // Auto-delete: si la herramienta encontro referencias sin uso, eliminarlas directamente
                            // (evita depender del generador LLM para una tarea mecanica de borrado)
                            let furDeletedCount = 0;
                            if (shouldFurDelete && furResult.unusedReferences.length > 0 && Array.isArray(blocks)) {
                                // Eliminar de mayor a menor indice para no desfasarse
                                const sortedDesc = [...furResult.unusedReferences].sort((a, b) => b.blockIndex - a.blockIndex);
                                for (const ref of sortedDesc) {
                                    if (ref.blockIndex >= 0 && ref.blockIndex < blocks.length && blocks[ref.blockIndex]?.type === 'Reference') {
                                        blocks.splice(ref.blockIndex, 1);
                                        furDeletedCount += 1;
                                    }
                                }
                            }
                            logToolCall(call.name, Date.now() - t0fur, furDeletedCount, call.args);
                            info(`[loop find_unused_references] ${furResult.totalReferences} refs totales, ${furResult.unusedReferences.length} sin uso, ${furDeletedCount} eliminadas (${Date.now() - t0fur}ms)`);
                            const furLines = [
                                '',
                                `━━━ HERRAMIENTA: ${call.name} ━━━`,
                                `Resultado: ${furResult.totalReferences} referencias totales, ${furResult.unusedReferences.length} sin citas en el texto.`,
                            ];
                            if (furDeletedCount > 0) {
                                furLines.push(`Accion: ${furDeletedCount} referencia${furDeletedCount !== 1 ? 's' : ''} eliminada${furDeletedCount !== 1 ? 's' : ''} automaticamente.`);
                                furLines.push(`Referencias eliminadas:\n${furResult.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year})`).join('\n')}`);
                            } else if (furResult.unusedReferences.length > 0) {
                                furLines.push(`Referencias sin uso (no eliminadas — verificar indices):\n${furResult.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year}) — "${r.referenceText}"`).join('\n')}`);
                            } else {
                                furLines.push('Todas las referencias estan citadas en el texto.');
                            }
                            furLines.push(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
                            toolContextStr += furLines.filter(Boolean).join('\n');
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            furSummary = {
                                deletedCount: furDeletedCount,
                                total: furResult.totalReferences,
                                details: furResult.unusedReferences.map(r => `Bloque ${r.blockIndex}: ${r.author} (${r.year}) — "${r.referenceText}"`),
                            };
                            await markStep(call, 'completed');
                            continue;
                        }
                        if (call.name === 'correct_references') {
                            // Actualizar el planned step con el detail correcto según modo de enriquecimiento
                            // disableEnrichment = sin lookup bibliográfico externo.
                            // verify_reference_content_APA7/check_link_connectivity siguen siendo independientes del provider.
                            const hasSearchApiKey = !!effectiveApiKey?.trim();
                            const hasFetchedReferenceContent = Boolean(referenceContentContext.trim());
                            const refDetail = disableEnrichment
                                ? hasFetchedReferenceContent ? 'contenido leído de URLs' : 'solo contexto local del documento'
                                : hasSearchApiKey ? 'búsqueda externa + Crossref' : 'Crossref público';
                            const refPlanned = plannedSteps.get(call);
                            if (refPlanned) {
                                const updated = { ...refPlanned, detail: refDetail };
                                plannedSteps.set(call, updated);
                                await send({ reasoning_step: { ...updated, status: 'running' } });
                            } else {
                                await markStep(call, 'running');
                            }
                            // Emitir status 'searching' siempre que haya lookup externo de referencias disponible.
                            if (!disableEnrichment) await send({ status: 'searching' });
                            const t0ref = Date.now();
                            const lookupContext = await buildReferenceLookupContext(
                                intentMessage,
                                blocks ?? [],
                                effectiveApiKey,
                                disableEnrichment,
                            );
                            const combinedReferenceContext = [lookupContext, referenceContentContext]
                                .filter(context => Boolean(context?.trim()))
                                .join('\n\n');
                            await send({ status: 'reviewing_references' });
                            referenceCorrectionResult = await runReferenceCorrectionWithAi({
                                blocks: blocks ?? [],
                                ...llmToolProviderInput,
                                userMessage: intentMessage,
                                lookupContext: combinedReferenceContext,
                                disableEnrichment,
                                signal: AbortSignal.timeout(300_000), // 5 minutos para docs grandes
                            });
                            blocks = referenceCorrectionResult.blocks;
                            logToolCall(call.name, Date.now() - t0ref, referenceCorrectionResult?.blocks?.length ?? 0, call.args);
                            const refModCount = countStructuredReviewChanges(referenceCorrectionResult);
                            toolContextStr += [
                                '',
                                `━━━ HERRAMIENTA: ${call.name} ━━━`,
                                `Resultado: ${refModCount > 0 ? `${refModCount} referencias ajustadas` : 'Sin cambios pendientes en referencias'}.`,
                                `Explicación: ${normalizeSpacing(referenceCorrectionResult?.explanation ?? 'Revisión completada.')}`,
                                `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                            ].join('\n');
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            await markStep(call, 'completed');
                            continue;
                        }
                        if (call.name === 'resolve_comments') {
                            await markStep(call, 'running');
                            // En flujo SOLUCIONAR ya existe commentContext específico — no duplicar con todos los comentarios
                            if (!solvingComment) {
                                const compressed: { id: string; t: string; b: number[] }[] = Array.isArray(compressedComments) ? compressedComments : [];
                                if (compressed.length > 0) {
                                    const commentStep = addStep(chain, { phase: 'execute', label: `Cargando ${compressed.length} comentarios pendientes`, detail: 'Contexto de revisión disponible para el editor', toolName: call.name, outcome: 'ok' });
                                    await send({ reasoning_step: commentStep, thought: `Procesando ${compressed.length} comentarios de revisión pendientes.` });
                                    const commentLines = compressed.map(c => `  - id:"${c.id}" | bloques:[${c.b.join(',')}] | "${c.t}"`).join('\n');
                                    skillContext += `\n\nCOMENTARIOS DE REVISIÓN PENDIENTES:\n${commentLines}\n\nResuelve los que sean aplicables según el mensaje del usuario e incluye sus IDs en resolved_comment_ids del JSON.`;
                                }
                            }
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            executedAny = true;
                            continue;
                        }
                        // Actualizar el planned step con detalle dinámico y transicionar a 'running'
                        // (en lugar de crear un segundo step duplicado)
                        let plannedStep = plannedSteps.get(call);
                        if (call.name === 'search_document' || call.name === 'grep_search') {
                            const sqQuery = normalizePlannerTextArg(call.args.query ?? call.args.regex);
                            const dynamicDetail = sqQuery
                                ? `"${sqQuery.slice(0, 50)}"${call.args.type ? ` · tipo: ${call.args.type}` : ''}`
                                : (call.args.type ? `tipo: ${call.args.type}` : '');
                            if (plannedStep) {
                                // Actualizar el Map con el detail dinámico para que markStep('completed') lo preserva
                                plannedStep = { ...plannedStep, detail: dynamicDetail };
                                plannedSteps.set(call, plannedStep);
                                await send({ reasoning_step: { ...plannedStep, status: 'running' } });
                            }
                        } else if (call.name === 'read_blocks') {
                            const dynamicDetail = formatReadBlocksRange(call.args as Record<string, unknown> | undefined);
                            if (plannedStep) {
                                plannedStep = { ...plannedStep, detail: dynamicDetail };
                                plannedSteps.set(call, plannedStep);
                                await send({ reasoning_step: { ...plannedStep, status: 'running' } });
                            }
                        } else if (call.name === 'edit_document') {
                            const editDetail = formatEditDocumentDetail(call.args as Record<string, unknown> | undefined);
                            if (plannedStep) {
                                plannedStep = { ...plannedStep, detail: editDetail };
                                plannedSteps.set(call, plannedStep);
                                await send({ reasoning_step: { ...plannedStep, status: 'running' } });
                            }
                        } else {
                            await markStep(call, 'running');
                        }

                        // ── INTERCEPCIÓN DIRECTA: edit_document no pasa por executeTool ──
                        if (call.name === 'edit_document') {
                            const t0edit = Date.now();
                            const rawOps: any[] = Array.isArray(call.args?.ops) ? call.args.ops : [];
                            const opsCount = rawOps.length;
                            let editResult: string;
                            let appliedCount = 0;
                            let changedUnits = 0;
                            let resultStatusSummary = '';
                            let editFailed = false;
                            if (opsCount > 0) {
                                const riskyRewrite = detectRiskyDeleteInsertRewrite(rawOps);
                                if (riskyRewrite) {
                                    warn(`[edit_document] ${riskyRewrite}`);
                                    editResult = `ERROR DE SEGURIDAD: ${riskyRewrite} Reintenta con sort_references si quieres ordenar referencias, con operaciones move para reordenar otros bloques existentes, o patch_text/modify para corregir texto puntual. Despues verifica el rango editado con read_blocks.`;
                                    editFailed = true;
                                } else {
                                const applyResult = applyOps(blocks ?? [], rawOps);
                                blocks = applyResult.blocks;
                                changedUnits = applyResult.appliedCount ?? 0;
                                appliedCount = countAppliedOpsForDisplay(opsCount, changedUnits, applyResult.warnings);
                                const structuredResults = formatApplyOpResults(applyResult.results);
                                resultStatusSummary = summarizeApplyOpResults(applyResult.results);
                                if (changedUnits > 0) {
                                    cumulativePlannerOps.push(...rawOps);
                                }
                                if (applyResult.warnings?.length > 0) {
                                    warn(`[edit_document] warnings: ${applyResult.warnings.join('; ')}`);
                                }
                                info(`[edit_document] ${appliedCount}/${opsCount} ops aplicadas en RAM (${changedUnits} cambio(s) internos) — total acumulado: ${cumulativePlannerOps.length}`);
                                if (changedUnits === 0 && opsCount > 0) {
                                    editFailed = true;
                                    editResult = `ERROR: Ninguna de las ${opsCount} operaciones se pudo aplicar. Las frases de búsqueda NO coinciden con el texto real del documento. DEBES usar read_blocks para leer los bloques que quieres editar, copiar el texto EXACTO (incluyendo puntuación, acentos, mayúsculas) y usarlo como oldText/search. No fabriques el texto de búsqueda de memoria. Total acumulado: ${cumulativePlannerOps.length}.${applyResult.warnings?.length ? ' Advertencias: ' + applyResult.warnings.join('; ') : ''}${structuredResults}`;
                                } else {
                                    editResult = `Operaciones aplicadas con éxito. Se ejecutaron ${appliedCount} de ${opsCount} operaciones (${changedUnits} cambio(s) internos). Total acumulado: ${cumulativePlannerOps.length}. Puedes usar read_blocks/search_document para verificar el resultado.${structuredResults}`;
                                }
                                if (applyResult.warnings?.length > 0 && changedUnits > 0) {
                                    editResult = `EDICIÓN PARCIAL: se aplicaron ${appliedCount} de ${opsCount} operaciones (${changedUnits} cambio(s) internos), pero quedaron operaciones omitidas. NO declares la tarea como completada hasta reparar o verificar estas advertencias. Total acumulado: ${cumulativePlannerOps.length}. Advertencias: ${applyResult.warnings.join('; ')}${structuredResults}`;
                                }
                                }
                            } else if (call.args && Array.isArray((call.args as any).ops) && (call.args as any).ops.length === 0) {
                                info(`[edit_document] Llamada explícita sin operaciones (ops=[]). No se requiere aplicar cambios.`);
                                editResult = `Operaciones procesadas. No se enviaron operaciones (ops estaba vacío), asumiendo que verificaste que NO hay cambios que hacer. Si ya validaste todas las URLs requeridas, puedes detener el bucle o terminar.`;
                            } else if (call.args && Object.keys(call.args).length === 0) {
                                info(`[edit_document] Llamada explícita sin argumentos ({}). No se requiere aplicar cambios.`);
                                editResult = `Operación recibida sin argumentos ({}). Asumiendo que determinaste que NO hay cambios necesarios tras analizar las fuentes. Si ya validaste todo, puedes proceder a finalizar.`;
                            } else {
                                warn(`[edit_document] args.ops inválido o vacío. Args recibidos: ${JSON.stringify(call.args).slice(0, 200)}`);
                                editResult = `Error: el campo 'ops' está vacío o tiene formato incorrecto. Recuerda: ops=[{type:"replace_text", oldText:"...", newText:"..."}]. Args recibidos: ${JSON.stringify(call.args).slice(0, 150)}`;
                                editFailed = true;
                            }
                            logToolCall(call.name, Date.now() - t0edit, opsCount, call.args, (!call.args || (typeof call.args === 'object' && Object.keys(call.args).length > 0 && !Array.isArray((call.args as any).ops))) ? 'ops inválido' : undefined);
                            executedToolNames.push(call.name);
                            executedToolKeys.add(buildToolExecutionKey(call));
                            toolContextStr += `\n\n━━━ HERRAMIENTA: edit_document ━━━\nResultado: ${editResult}\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
                            toolContextStr = guardAggregateToolContext(toolContextStr, 'edit-document-result');
                            recordToolCallResults(loopDetectionState, [call], [editResult]);
                            executedAny = true;
                            // Update step detail with applied/total count
                            const opsDesc = formatEditDocumentDetail(call.args as Record<string, unknown> | undefined);
                            const completionDetail = opsCount > 0
                                ? `${editFailed ? 'Error' : `${appliedCount}/${opsCount} aplicadas`}${resultStatusSummary ? ` (${resultStatusSummary})` : ''} · ${opsDesc}`
                                : opsDesc;
                            if (plannedStep) {
                                await send({ reasoning_step: { ...plannedStep, detail: completionDetail, status: 'completed', outcome: editFailed ? 'failed' as const : (appliedCount > 0 || opsCount === 0 ? 'ok' as const : 'failed' as const) } });
                            } else {
                                await markStep(call, 'completed');
                            }
                            continue;
                        }
                        // ── FIN INTERCEPCIÓN edit_document ──

                        const toolExecStep = plannedStep ?? addStep(chain, { phase: 'execute', label: call.name, detail: '', toolName: call.name, status: 'running' });
                        const toolStartMs = Date.now();
                        const rawResult = await executeTool(
                            call,
                            blocks ?? [],
                            effectiveApiKey,
                            webSearchPrimaryModel as WebSearchModelId | undefined,
                            send,
                            intentMessage,
                            docTitle,
                            chain,
                            disableEnrichment,
                            { provider, codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled), sessionId: typeof sessionId === 'string' ? sessionId : undefined, webSearchBackend: webSearchBackend === 'zai' ? 'zai' : 'auto', zaiApiKey: typeof bodyApiKey === 'string' ? bodyApiKey : undefined },
                        );
                        if (!rawResult) {
                            logToolCall(call.name, Date.now() - toolStartMs, 0, call.args, 'resultado vacío');
                            recordToolExecution(toolExecutionRecords, toolExecutionByKey, call, 'skipped', loopCount + 1, { error: 'resultado vacio' });
                            finalizeStep(chain, toolExecStep.stepIndex, 'skipped');
                            continue;
                        }
                        // Context guard: truncar resultados grandes antes de inyectar al contexto (patrón openclaw)
                        const result = guardToolResult(rawResult, call.name);
                        logToolCall(call.name, Date.now() - toolStartMs, result.length, call.args);
                        executedToolNames.push(call.name);
                        executedToolKeys.add(buildToolExecutionKey(call));
                        // Formato estructurado por herramienta (inspirado en Cline's tool_result injection)
                        const toolResultEntry = [
                            '',
                            `━━━ HERRAMIENTA: ${call.name} ━━━`,
                            `Parámetros: ${JSON.stringify(call.args).slice(0, 200)}`,
                            `Resultado:`,
                            result,
                            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
                        ].join('\n');
                        toolContextStr += toolResultEntry;
                        toolContextStr = guardAggregateToolContext(toolContextStr, 'tool-result');

                        if (call.name === 'verify_reference_content_APA7' || call.name === 'fetch_batch_references') {
                            const match = result.match(/Nuevo startIndex sugerido para la siguiente iteración: (\d+)/);
                            if (match && match[1]) {
                                recommendedNextReferenceIndex = Math.max(recommendedNextReferenceIndex, Number(match[1]));
                            }
                        }

                        // search_document y read_blocks → también van al documentToolContext
                        // para que el editor principal los vea en modo lazy (docs grandes)
                        // Deduplicar: evitar lecturas duplicadas (patrón Cline + dedup de rango solapante)
                        if (call.name === 'fetch_batch_references') {
                            const batchEnd = getFetchBatchEndIndex(call, referenceCount);
                            if (typeof batchEnd === 'number') {
                                fetchedReferenceEndIndex = Math.max(fetchedReferenceEndIndex, batchEnd);
                            }
                        }

                        if (call.name === 'search_document' || call.name === 'read_blocks') {
                            const dedupKey = `${call.name}:${JSON.stringify(call.args)}`;
                            // Para read_blocks: si el rango nuevo está contenido en uno ya leído, no agregar
                            let alreadyCovered = documentToolKeys.has(dedupKey);
                            if (!alreadyCovered && call.name === 'read_blocks') {
                                const newFrom = Number(call.args?.from ?? 0);
                                const newTo = Number(call.args?.to ?? 0);
                                for (const existingKey of documentToolKeys) {
                                    if (!existingKey.startsWith('read_blocks:')) continue;
                                    try {
                                        const existingArgs = JSON.parse(existingKey.replace('read_blocks:', ''));
                                        const exFrom = Number(existingArgs.from ?? 0);
                                        const exTo = Number(existingArgs.to ?? 0);
                                        if (newFrom >= exFrom && newTo <= exTo) { alreadyCovered = true; break; }
                                    } catch { /* ignorar */ }
                                }
                            }
                            if (!alreadyCovered) {
                                documentToolKeys.add(dedupKey);
                                documentToolContext += toolResultEntry;
                                // AR-4: registrar rango leído para que el planner no lo repita
                                if (call.name === 'read_blocks') {
                                    const rbFrom = Number(call.args?.from ?? 0);
                                    const rbTo = Number(call.args?.to ?? 0);
                                    documentReadRanges.add(`${rbFrom}-${rbTo}`);
                                    for (let i = rbFrom; i <= rbTo; i++) fetchedBlockIndices.add(i);
                                }
                                // Registrar índices devueltos con JSON completo por search_document
                                // (auto-full_json para Tables/ListItems, o full_json=true explícito)
                                if (call.name === 'search_document') {
                                    const idxMatches = result.matchAll(/>>>\s*\[(\d+)\]/g);
                                    for (const m of idxMatches) fetchedBlockIndices.add(Number(m[1]));
                                }
                            }
                        }
                        // Nota: edit_document nunca llega aquí — fue interceptado con continue en la sección anterior.
                        if (call.name === 'web_search') {
                            webContext += `\n\n${result}`;
                            // Update detail with result size
                            const resultLen = rawResult?.length ?? 0;
                            const webDetail = resultLen > 0 ? `${resultLen.toLocaleString()} chars` : '';
                            if (plannedStep) {
                                await send({ reasoning_step: { ...plannedStep, detail: webDetail || plannedStep.detail, status: 'completed', outcome: 'ok' as const } });
                            } else {
                                await markStep(call, 'completed');
                            }
                        } else if (call.name === 'check_link_connectivity' || call.name === 'audit_all_links') {
                            verifyContext += `\n\n${result}`;
                            await markStep(call, 'completed');
                        } else if (call.name === 'verify_reference_content_APA7' || call.name === 'fetch_batch_references') {
                            referenceContentContext += `\n\n${result}`;
                            await markStep(call, 'completed');
                        } else if (call.name === 'resolve_doi') {
                            doiContext += `\n\n${result}`;
                            await markStep(call, 'completed');
                        } else if (call.name === 'plan_long_form_writing') {
                            longFormContext += `\n\n${result}`;
                            longFormToolApplied = true;
                            await markStep(call, 'completed');
                        } else if (call.name === 'add_comments' || call.name === 'edit_comments') {
                            skillContext += `\n\n${result}`;
                            await markStep(call, 'completed');
                        } else if (call.name.startsWith('skill_')) {
                            skillContext += `\n\n${result}`;
                            // Actualizar complexity según el skill activo (tabla formal en taskClassifier)
                            activatedSkillRole = call.name.replace(/^skill_/, '');
                            const skillTier = getSkillComplexity(activatedSkillRole);
                            if (skillTier) {
                                complexity = skillTier;
                                info(`[task] complexity actualizada por skill=${activatedSkillRole} → ${skillTier}`);
                            }
                            await markStep(call, 'completed');
                        } else {
                            // search_document, grep_search, read_blocks, etc.
                            await markStep(call, 'completed');
                        }
                        // Registrar resultado para detección de bucles (QW-4: progress tracking por hash)
                        recordToolCallResults(loopDetectionState, [call], [result]);
                        executedAny = true;
                    } catch (toolErr) {
                        const detail = String((toolErr as any)?.message ?? toolErr ?? 'error desconocido');
                        warn(`[tool] ${call.name} failed: ${detail}`);
                        logToolCall(call.name, 0, 0, call.args, detail);
                        recordToolExecution(toolExecutionRecords, toolExecutionByKey, call, 'failed', loopCount + 1, { error: detail });
                        toolContextStr += `\n\n[HERRAMIENTA ${call.name} FALLÓ]: ${detail}`;
                        recordToolCallResults(loopDetectionState, [call], [`ERROR: ${detail}`]);
                        const planned = plannedSteps.get(call);
                        if (planned) {
                            await send({ reasoning_step: { ...planned, status: 'completed', outcome: 'failed' } });
                        }
                        await send({ status: 'thinking' });
                    }
                }

                if (
                    referenceCount > 0
                    && fetchedReferenceEndIndex > 0
                    && fetchedReferenceEndIndex < referenceCount
                    && loopCount < dynamicMaxLoops - 1
                ) {
                    info(`[loop] Posponiendo correcciones finales hasta completar lotes de referencias (${fetchedReferenceEndIndex}/${referenceCount})`);
                    // Fix #3: En lugar de volver al inicio del while y re-invocar al planner
                    // completo (que puede planificar cosas distintas o desorienfarse), inyectamos
                    // directamente la siguiente llamada al lote y continuamos sin replanning.
                    // Esto garantiza que el barrido secuencial es determinista y no desperdicia
                    // un loop extra en planning.
                    if (availablePlannerToolNames.has('fetch_batch_references')) {
                        const nextBatchCall: ToolCall = {
                            name: 'fetch_batch_references',
                            args: { startIndex: fetchedReferenceEndIndex, limit: 10 },
                        };
                        const batchEnd = getFetchBatchEndIndex(nextBatchCall, referenceCount);
                        const rawBatchResult = await executeTool(
                            nextBatchCall,
                            blocks ?? [],
                            effectiveApiKey,
                            webSearchPrimaryModel as WebSearchModelId | undefined,
                            send,
                            intentMessage,
                            docTitle,
                            chain,
                            disableEnrichment,
                            { provider, codexManagedWebSearchEnabled: Boolean(codexManagedWebSearchEnabled), sessionId: typeof sessionId === 'string' ? sessionId : undefined, webSearchBackend: webSearchBackend === 'zai' ? 'zai' : 'auto', zaiApiKey: typeof bodyApiKey === 'string' ? bodyApiKey : undefined },
                        );
                        if (rawBatchResult) {
                            const batchResult = guardToolResult(rawBatchResult, 'fetch_batch_references');
                            logToolCall('fetch_batch_references', 0, batchResult.length, nextBatchCall.args);
                            referenceContentContext += `\n\n${batchResult}`;
                            const matchNext = batchResult.match(/Nuevo startIndex sugerido para la siguiente iteraci[oó]n: (\d+)/);
                            if (matchNext && matchNext[1]) {
                                recommendedNextReferenceIndex = Math.max(recommendedNextReferenceIndex, Number(matchNext[1]));
                            }
                            if (typeof batchEnd === 'number') {
                                fetchedReferenceEndIndex = Math.max(fetchedReferenceEndIndex, batchEnd);
                            }
                        }
                    }
                    consecutiveEmptyRounds = 0;
                    loopCount++;
                    continue;
                }

                if (
                    referenceCorrectionRequested
                    && fetchedReferenceEndIndex >= referenceCount
                    && !referenceCorrectionResult
                    && loopCount < dynamicMaxLoops - 1
                ) {
                    info('[loop] Continuando para ejecutar correct_references antes de generar');
                    consecutiveEmptyRounds = 0;
                    loopCount++;
                    continue;
                }

                if (
                    inTextCitationValidationRequested
                    && (
                        (correctInTextCitationRequested && !citationCorrectionResult)
                        || (auditInTextCitationRequested && !citationAuditResult)
                    )
                    && (!referenceCorrectionRequested || referenceCorrectionResult)
                    && loopCount < dynamicMaxLoops - 1
                ) {
                    info('[loop] Continuando para ejecutar herramientas de citas intratextuales antes de generar');
                    consecutiveEmptyRounds = 0;
                    loopCount++;
                    continue;
                }

                // AR-3: detectar rondas sin progreso real (checkNoProgressWarning analiza hashes)
                const noProgressMsg = checkNoProgressWarning(loopDetectionState);
                if (noProgressMsg) {
                    consecutiveEmptyRounds++;
                    if (consecutiveEmptyRounds >= MAX_CONSECUTIVE_EMPTY_ROUNDS) {
                        await send({ thought: noProgressMsg });
                        toolContextStr += `\n\n${noProgressMsg}`;
                        loopExitReason = 'no_progress';
                        break;
                    }
                    toolContextStr += `\n\n${noProgressMsg}`;
                } else {
                    consecutiveEmptyRounds = 0;
                }

                if (citationCorrectionResult || citationAuditResult || referenceCorrectionResult || parentheticalCitationResult) {
                    // Si la auditoria encontró issues después de que correct_in_text_citations ya corrió,
                    // reintentar la corrección (hasta MAX_CITATION_CORRECTION_RETRIES veces)
                    const auditFoundIssues = citationAuditResult && (citationAuditResult.unmatchedCitations ?? citationAuditResult.issues?.length ?? 0) > 0;
                    const correctionAlreadyRan = Boolean(citationCorrectionResult);
                    const correctionStillNeeded = correctInTextCitationRequested && !correctionAlreadyRan && auditFoundIssues;
                    const reCorrectionNeeded = correctInTextCitationRequested && correctionAlreadyRan && auditFoundIssues
                        && citationCorrectionRetries < MAX_CITATION_CORRECTION_RETRIES;
                    if ((correctionStillNeeded || reCorrectionNeeded) && loopCount < dynamicMaxLoops - 1) {
                        // Fix #4: expandir scope a 'full' ANTES de continuar el loop,
                        // para que el planner pueda incluir herramientas de lectura del cuerpo
                        if (auditFoundIssues && sectionInfo && editScope !== 'full') {
                            info(`[scope] Expandiendo editScope de "${editScope}" a "full" por ${citationAuditResult?.issues?.length ?? citationAuditResult?.unmatchedCitations ?? 0} citas huérfanas (en-loop)`);
                            editScope = 'full';
                            sectionInfo = null;
                        }
                        if (reCorrectionNeeded) {
                            citationCorrectionRetries++;
                            // Limpiar el resultado anterior para que la herramienta se re-ejecute
                            citationCorrectionResult = null;
                            info(`[loop] Auditoria encontro ${citationAuditResult?.issues?.length ?? citationAuditResult?.unmatchedCitations ?? 0} issues post-corrección — reintentando correct_in_text_citations (intento ${citationCorrectionRetries}/${MAX_CITATION_CORRECTION_RETRIES})`);
                        } else {
                            info('[loop] Auditoria encontro issues — continuando para ejecutar correct_in_text_citations');
                        }
                        consecutiveEmptyRounds = 0;
                        loopCount++;
                        continue;
                    }
                    if (reCorrectionNeeded && citationCorrectionRetries >= MAX_CITATION_CORRECTION_RETRIES) {
                        info(`[loop] Se alcanzó el límite de ${MAX_CITATION_CORRECTION_RETRIES} reintentos de corrección — generando con issues pendientes`);
                    }
                    loopExitReason = 'specialized_tool_result';
                    break;
                }

                if (!executedAny) {
                    loopExitReason = 'no_tools_executed';
                    break;
                }

                // Si la ronda solo usó herramientas de inspección (lectura), no es el paso final —
                // continuar siempre para dar al LLM la oportunidad de actuar con el contexto recopilado
                // Patrón Cline: las inspection-only rounds nunca cuentan como "done"
                if (isTerminalLocalEditRound(callsToRun, cumulativePlannerOps)) {
                    loopExitReason = 'local_edit_applied';
                    break;
                }

                const inspectionOnly = callsToRun.every(c =>
                    c.name === 'read_blocks' || c.name === 'search_document'
                );
                if (inspectionOnly && loopCount < dynamicMaxLoops - 1) {
                    loopCount++;
                    continue;
                }

                loopCount++;
            }

            if (!disableEnrichment && !webContext && hasDocument && toolContextStr.includes('correct_references')) {
                try {
                    const publicLookupContext = await buildPublicReferenceLookupContext(intentMessage, blocks ?? []);
                    if (publicLookupContext) {
                        webContext = publicLookupContext;
                    }
                } catch (publicLookupErr) {
                    warn('public reference lookup failed, continuing without:', publicLookupErr);
                }
            }

            if (aiLongFormPlan) {
                const longFormSubagentResult = await runLongFormSubagents({
                    plan: aiLongFormPlan,
                    userMessage: intentMessage,
                    docTitle,
                    toolContextStr,
                    provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    claudeCodePath: claudeCodePath as string | undefined,
                    claudeCodeModel: claudeCodeModel as string | undefined,
                    send,
                    zaiModels,
                    codexToken,
                    codexModel,
                    codexReasoningEffort,
                    codexTextVerbosity,
                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                    codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                    codexNativeWebSearchAllowedDomains: Array.isArray(codexNativeWebSearchAllowedDomains) ? codexNativeWebSearchAllowedDomains.filter((item: unknown): item is string => typeof item === 'string') : undefined,
                    codexNativeWebSearchContextSize: (codexNativeWebSearchContextSize === 'low' || codexNativeWebSearchContextSize === 'medium' || codexNativeWebSearchContextSize === 'high') ? codexNativeWebSearchContextSize : undefined,
                    ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                    ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                });

                longFormDraftContext = [
                    '\n\nBORRADOR PRELIMINAR GENERADO POR SUBAGENTES (planner + writers por sección):',
                    longFormSubagentResult.draft,
                    `\nRunID de orquestación: ${longFormSubagentResult.runId}.`,
                    `\nMeta de extensión: ${longFormSubagentResult.plan.totalWords} palabras para ${longFormSubagentResult.plan.pages} páginas.`,
                    longFormSubagentResult.failedSections > 0
                        ? `Secciones con fallback por error: ${longFormSubagentResult.failedSections}.`
                        : 'Todas las secciones se generaron sin fallos terminales.',
                    'INSTRUCCIÓN: convierte este borrador en bloques APA válidos y mantenlo íntegro, sin comprimirlo en un resumen.',
                ].join('\n');
            }

            const buildCurrentPendingItems = () => [
                ...buildToolExecutionPendingItems(toolExecutionRecords),
                ...buildVerificationPendingItems({
                    referenceCount,
                    fetchedReferenceEndIndex,
                    referenceCorrectionRequested,
                    referenceCorrectionDone: Boolean(referenceCorrectionResult),
                    correctInTextCitationRequested,
                    citationCorrectionDone: Boolean(citationCorrectionResult),
                    auditInTextCitationRequested,
                    citationAuditDone: Boolean(citationAuditResult),
                }),
            ];

            const finalCitationAuditCounts = getCitationAuditCounts(citationAuditResult);
            const hasUnresolvedCitationAudit = finalCitationAuditCounts.unmatched > 0 || finalCitationAuditCounts.issues > 0;
            if (hasUnresolvedCitationAudit && citationAuditResult) {
                const auditEditorContext = buildCitationAuditEditorContext(citationAuditResult);
                toolContextStr += `\n\n${auditEditorContext}`;
                toolContextStr = guardAggregateToolContext(toolContextStr, 'citation-audit-pending');
                const pendingAuditStep = addStep(chain, {
                    phase: 'reflect',
                    label: 'Pendientes de citas detectados',
                    detail: `${finalCitationAuditCounts.unmatched} cita${finalCitationAuditCounts.unmatched !== 1 ? 's' : ''} sin correspondencia exacta`,
                    outcome: 'partial',
                });
                await send({ reasoning_step: pendingAuditStep });
                // Las citas huérfanas pueden estar en párrafos del cuerpo, no solo en referencias.
                // Expandir el scope a 'full' para que el generator pueda tocar cualquier bloque.
                if (sectionInfo) {
                    info(`[scope] Expandiendo editScope de "${editScope}" a "full" por ${finalCitationAuditCounts.unmatched} citas huérfanas`);
                    editScope = 'full';
                    sectionInfo = null;
                }
            }

            if (parentheticalCitationResult && !hasUnresolvedCitationAudit) {
                const modCount = parentheticalCitationResult.modifiedBlocks ?? 0;
                const explanation = modCount > 0
                    ? `Convertí las citas intratextuales al formato parentético APA 7 (Autor, Año). Bloques modificados: ${modCount}.`
                    : 'Revisé las citas intratextuales y ya estaban en formato parentético APA 7.';
                const parReflect = addStep(chain, { phase: 'reflect', label: 'Citas parentéticas revisadas', detail: modCount > 0 ? `${modCount} bloque${modCount !== 1 ? 's' : ''} con citas corregido${modCount !== 1 ? 's' : ''}` : 'Citas ya en formato correcto', outcome: 'ok' });
                await send({
                    reasoning_step: parReflect,
                    blocks: parentheticalCitationResult.blocks,
                    explanation: appendVerificationLimitations(explanation, buildCurrentPendingItems()),
                    citationReview: parentheticalCitationResult,
                    ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
                });
                return;
            }

            if (citationCorrectionResult) {
                // Enviar los bloques corregidos aunque la auditoria tenga pendientes.
                // Las correcciones que SI se pudieron hacer son validas y deben aplicarse.
                // Los pendientes se reportan en la explicacion para revision manual.
                const citModifiedCount = countStructuredReviewChanges(citationCorrectionResult);
                const auditCounts = getCitationAuditCounts(citationAuditResult);
                const citationOutcome = auditCounts.unmatched > 0 || auditCounts.issues > 0 ? 'partial' : 'ok';
                const citReflect = addStep(chain, {
                    phase: 'reflect',
                    label: citationOutcome === 'partial' ? 'Citas revisadas con pendientes' : 'Citas en el texto revisadas',
                    detail: citModifiedCount > 0
                        ? `${citModifiedCount} bloque${citModifiedCount !== 1 ? 's' : ''} con citas ajustado${citModifiedCount !== 1 ? 's' : ''}${citationOutcome === 'partial' ? `; ${auditCounts.unmatched} cita${auditCounts.unmatched !== 1 ? 's' : ''} pendiente${auditCounts.unmatched !== 1 ? 's' : ''}` : ''}`
                        : 'Sin cambios pendientes en citas intratextuales',
                    outcome: citationOutcome
                });
                const combinedExplanation = buildCombinedReviewExplanation({
                    referenceCorrection: referenceCorrectionResult,
                    citationCorrection: citationCorrectionResult,
                    citationAudit: citationAuditResult,
                    unusedReferences: furSummary,
                });
                await send({
                    reasoning_step: citReflect,
                    blocks: citationCorrectionResult.blocks,
                    explanation: appendVerificationLimitations(combinedExplanation, buildCurrentPendingItems()),
                    citationReview: citationCorrectionResult,
                    ...(citationAuditResult ? { citationAudit: citationAuditResult } : {}),
                    ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
                });
                return;
            }

            if (citationAuditResult && !hasUnresolvedCitationAudit) {
                const auditCounts = getCitationAuditCounts(citationAuditResult);
                const auditOutcome = auditCounts.unmatched > 0 || auditCounts.issues > 0 ? 'partial' : 'ok';
                const auditReflect = addStep(chain, {
                    phase: 'reflect',
                    label: auditOutcome === 'partial' ? 'Auditoría con pendientes' : 'Auditoría completada',
                    detail: `${auditCounts.issues} problema${auditCounts.issues !== 1 ? 's' : ''} encontrado${auditCounts.issues !== 1 ? 's' : ''}`,
                    outcome: auditOutcome
                });
                const combinedExplanation = buildCombinedReviewExplanation({
                    referenceCorrection: referenceCorrectionResult,
                    citationAudit: citationAuditResult,
                    unusedReferences: furSummary,
                });
                // Fix #4: Cuando auditamos citas después de también haber corregido referencias
                // y/o citas en el texto, debemos enviar el estado más actualizado de los bloques.
                // Prioridad: citationCorrectionResult.blocks > referenceCorrectionResult.blocks > blocks
                const auditFinalBlocks = (citationCorrectionResult as any)?.blocks ?? (referenceCorrectionResult as any)?.blocks ?? blocks;
                await send({
                    reasoning_step: auditReflect,
                    ...(referenceCorrectionResult || citationCorrectionResult ? { blocks: auditFinalBlocks } : {}),
                    explanation: appendVerificationLimitations(combinedExplanation, buildCurrentPendingItems()),
                    citationAudit: citationAuditResult,
                    ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
                    ...(citationCorrectionResult ? { citationReview: citationCorrectionResult } : {}),
                });
                return;
            }

            if (referenceCorrectionResult) {
                const refCount = referenceCorrectionResult.blocks?.filter((b: any) => b.type === 'Reference').length ?? 0;
                const refModifiedCount = countStructuredReviewChanges(referenceCorrectionResult);
                const refReflect = addStep(chain, {
                    phase: 'reflect',
                    label: 'Referencias revisadas',
                    detail: refModifiedCount > 0
                        ? `${refModifiedCount} bloque${refModifiedCount !== 1 ? 's' : ''} de referencia ajustado${refModifiedCount !== 1 ? 's' : ''}`
                        : `${refCount} referencia${refCount !== 1 ? 's' : ''} revisada${refCount !== 1 ? 's' : ''} sin cambios pendientes`,
                    outcome: 'ok'
                });
                await send({
                    reasoning_step: refReflect,
                    blocks: referenceCorrectionResult.blocks,
                    explanation: appendVerificationLimitations(referenceCorrectionResult.explanation, buildCurrentPendingItems()),
                    referenceReview: referenceCorrectionResult,
                });
                return;
            }

            const focusedBlocks: any[] = sectionInfo ? sectionInfo.section : blocks;
            const blocksJson = hasDocument ? JSON.stringify(focusedBlocks) : null;

            // skillContext ya fue llenado por el planner si llamó un skill_ tool.
            // La auto-selección por triggers ha sido deshabilitada por petición del usuario para evitar activaciones inesperadas.
            if (!skillContext && cumulativePlannerOps.length === 0) {
                // info(`[skill] No skill selected for message: ${intentMessage || message}`);
            }
            const agentRole: AgentRole = 'writer';

            // Contexto de comentario siendo resuelto (solo flujo SOLUCIONAR)
            const commentContext = buildCommentResolutionContext(solvingComment, relatedComments ?? []);

            // ── Auto-retry inspirado en Cline's consecutiveMistakeCount + recursive re-call ──────────
            // Si el modelo no produce ---JSON--- o todas las ops fallan, reintentamos una vez
            // inyectando un prompt de corrección, análogo a Cline's noToolsUsed() feedback loop.
            
            // -------- BYPASS DEL EDITOR PRINCIPAL --------
            if (cumulativePlannerOps.length > 0) {
                info(`[bypass] cumulativePlannerOps=${cumulativePlannerOps.length} — saltando editor principal`);
                await send({ status: 'generating' });
                const reflectStep = addStep(chain, {
                    phase: 'reflect',
                    label: 'Finalizando edición iterativa',
                    detail: `Se aplicaron ${cumulativePlannerOps.length} operaciones progresivas.`,
                    outcome: 'ok',
                });
                await send({ reasoning_step: reflectStep });

                // Emitir los ops como evento SSE y también el document modificado
                await send({
                    ops: cumulativePlannerOps,
                    blocks: blocks,
                    explanation: buildCumulativePlannerOpsExplanation(cumulativePlannerOps),
                    selected_skill: "Planificador_Incremental",
                    memory_set: [],
                    resolved_comment_ids: []
                });

                // Cerrar el stream normalmente — el handler principal lo devolverá al frontend
                return;
            }
            // ---------------------------------------------

            let retryGenContext = '';
            let generationAttempt = 0;
            generationLoop: while (generationAttempt < 2) {
                generationAttempt++;
                const generationStep = addStep(chain, {
                    phase: 'reflect',
                    label: hasDocument ? 'Aplicando cambios al documento' : 'Redactando respuesta',
                    detail: generationAttempt > 1 ? 'Reintento de generación estructurada' : 'Construyendo la salida final',
                    status: 'running',
                });
                await send({ reasoning_step: generationStep });

                const executedSkillNames = Array.from(new Set(executedToolNames.filter(name => name.startsWith('skill_'))))
                    .map(name => name.replace(/^skill_/, ''));
                const pendingVerificationItems = buildCurrentPendingItems();
                const toolExecutionEvidence = buildToolExecutionEvidence(toolExecutionRecords);
                const executionEvidenceContext = [
                    '\nEVIDENCIA DE EJECUCIÓN REAL:',
                    `- Motivo de salida del bucle de herramientas: ${loopExitReason}.`,
                    ...toolExecutionEvidence,
                    `- Herramientas ejecutadas con éxito: ${executedToolNames.length > 0 ? executedToolNames.join(', ') : 'ninguna'}.`,
                    `- Verificación HTTP de URLs: ${executedToolNames.some(name => name === 'check_link_connectivity' || name === 'audit_all_links') ? 'sí' : 'no'}.`,
                    `- Búsqueda web con fuentes: ${webContext ? 'sí' : 'no'}.`,
                    `- Lectura del contenido de URLs: ${executedToolNames.some(name => name === 'verify_reference_content_APA7' || name === 'fetch_batch_references') ? 'sí' : 'no'}.`,
                    `- Corrección formal de referencias: ${referenceCorrectionResult ? 'sí' : 'no'}.`,
                    `- Barrido de referencias leidas: ${referenceCount > 0 && fetchedReferenceEndIndex > 0 ? `${Math.min(fetchedReferenceEndIndex, referenceCount)}/${referenceCount}` : 'no iniciado'}.`,
                    `- Correccion de citas intratextuales: ${citationCorrectionResult ? 'si' : 'no'}.`,
                    `- Auditoria de citas intratextuales: ${citationAuditResult ? `sí (${finalCitationAuditCounts.total} revisadas, ${finalCitationAuditCounts.unmatched} sin correspondencia, ${finalCitationAuditCounts.issues} problemas)` : 'no'}.`,
                    `- Obligaciones pendientes: ${pendingVerificationItems.length > 0 ? pendingVerificationItems.join(' | ') : 'ninguna'}.`,
                    `- Skills realmente cargadas: ${executedSkillNames.length > 0 ? executedSkillNames.join(', ') : 'ninguna'}.`,
                    'REGLA CRÍTICA: En la explicación final, NO afirmes acciones que no estén respaldadas por la evidencia anterior. Si no se ejecutó correct_references, no digas que corregiste APA 7. Si no hubo fuentes web suficientes, no afirmes validación semántica total.',
                    citationAuditResult && (finalCitationAuditCounts.unmatched > 0 || finalCitationAuditCounts.issues > 0)
                        ? [
                            `\nPRIORIDAD: La auditoría encontró ${finalCitationAuditCounts.unmatched} citas sin correspondencia exacta y ${finalCitationAuditCounts.issues} problemas. DEBES INTENTAR CORREGIRLAS en los bloques del documento usando ops quirúrgicas. No ignores estos hallazgos. Cada cita huérfana debe ser resuelta o reportada como pendiente explícito en la explicación final.`,
                            'DETALLE DE CITAS HUÉRFANAS (datos precisos para corregir):',
                            ...buildCitationAuditIssuePreview(citationAuditResult),
                            'INSTRUCCIÓN: Para cada cita arriba listada, busca el bloque por su índice, verifica si la cita coincide con alguna referencia por autor/año, y aplica la corrección con op modify o replace_text. Si no encuentras correspondencia, márcalo como pendiente en la explicación.',
                        ].join('\n')
                        : '',
                ].filter(Boolean).join('\n');

                const prompt = buildMainEditorPrompt({
                    webContext,
                    verifyContext,
                    doiContext,
                    skillContext,
                    longFormContext,
                    longFormDraftContext,
                    intentMessage,
                    effectiveMessage: intentMessage, // Usar solo el mensaje actual, el historial irá como mensajes nativos
                    hasDocument,
                    sectionInfo,
                    editScope,
                    blocksJson,
                    blocks,
                    agentRole,
                    selectionContext: selectionContext as { blockIndices: number[]; selectedText: string } | undefined,
                    commentContext,
                    focalIndices,
                    documentToolContext: documentToolContext || undefined,
                    referenceContentContext: referenceContentContext || undefined,
                    executionEvidenceContext,
                    promptVariant: selectPromptVariant(provider),
                    toolContextLength: (documentToolContext ?? '').length,
                    reviewOnly,
                    planOnly,
                }) + retryGenContext;


                // Thinking budget basado en complejidad de la tarea (estilo OpenClaw)
                // En retry (generationAttempt > 1) se aumenta +4000 para dar más margen al modelo
                const THINKING_BUDGET: Record<string, number> = {
                    trivial: 0,
                    simple: 4096,
                    moderate: 8192,
                    complex: 16384,
                };
                const thinkingBudgetBase = THINKING_BUDGET[complexity] ?? 4096;
                const thinkingBudget = generationAttempt > 1
                    ? Math.min(thinkingBudgetBase + 4000, 16384)
                    : thinkingBudgetBase;
                info(`[gen] attempt=${generationAttempt} provider=${provider} variant=${selectPromptVariant(provider)} complexity=${complexity} thinkingBudget=${thinkingBudget}`);

                // Streaming real: los tokens llegan conforme el modelo los genera
                const systemPrompt = findSkill('main_editor')?.body ?? "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, búsquedas o capacidades del sistema. Responde siempre con la información disponible. Usa citas intratextuales parentéticas (Autor, Año) salvo instrucción explícita del usuario en contra. Para tres o más autores usa et al. desde la primera cita.\n\n## Ortografía española\nEscribes en español. Respeta estrictamente la separación de palabras:\n- Separa SIEMPRE las palabras de los números con un espacio: \"en 2018\", \"de 300\", \"a 5\", \"con 17\", \"recibe 2\", \"obtiene 4\".\n- Separa SIEMPRE las comas de la palabra siguiente con un espacio: \"(Autor, 2020)\", \"et al., 2023\", \"(MinTIC, 2024)\".\n- NUNCA escribas palabras pegadas a dígitos ni comas sin espacio posterior. Revisa cada bloque antes de emitirlo.";
                // Para Claude Code: inyectar nivel de thinking en el system prompt (patrón OpenClaw)
                // thinkingBudget=0 (trivial) → sin hint; resto mapea a low/medium/high
                let effectiveSystemPrompt = systemPrompt;
                if (provider === 'claude-code' && thinkingBudget > 0) {
                    const thinkLevel =
                        thinkingBudget <= 4096 ? 'low' :
                            thinkingBudget <= 8192 ? 'medium' : 'high';
                    effectiveSystemPrompt += `\n\nRuntime: thinking=${thinkLevel}`;
                }
                const llmProvider = createProvider({
                    type: provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    claudeCodePath: claudeCodePath as string | undefined,
                    claudeCodeModel: claudeCodeModel as string | undefined,
                    codexToken,
                    codexModel,
                    codexReasoningEffort,
                    codexNativeWebSearchEnabled: Boolean(codexNativeWebSearchEnabled),
                    codexNativeWebSearchMode: codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
                    ollamaBaseUrl: typeof ollamaBaseUrl === 'string' ? ollamaBaseUrl : undefined,
                    ollamaModelId: typeof ollamaModelId === 'string' ? ollamaModelId : undefined,
                    deepseekModel: typeof deepseekModel === 'string' ? deepseekModel : undefined,
                });
                // Pasar historial como array nativo + prompt actual como último mensaje
                const editorMessages: LLMMessage[] = [
                    ...recentHistory
                        .filter((_, i, arr) => {
                            // Si el primer mensaje es 'assistant' (resumen), descartarlo si hay solo ese
                            if (i === 0 && arr[0].role === 'assistant' && arr.length === 1) return false;
                            return true;
                        })
                        .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
                    { role: 'user' as const, content: prompt },
                ];
                info(`[prompt] systemPrompt=${systemPrompt.length} prompt=${prompt.length} messages=${editorMessages.length} focusedBlocks=${focusedBlocks?.length ?? 0}`);
                // Session management para Claude Code (patrón OpenClaw: --session-id / --resume)
                let capturedClaudeSessionId: string | undefined;
                const newClaudeSessionId = crypto.randomUUID();
                const claudeSessionOptions = provider === 'claude-code' ? {
                    resumeSessionId: claudeCodeSessionId as string | undefined,
                    sessionId: claudeCodeSessionId ? undefined : newClaudeSessionId,
                    onSessionId: (id: string) => { capturedClaudeSessionId = id; },
                } : {};
                let capturedCodexSessionId: string | undefined;
                const codexSessionOptions = provider === 'openai-codex' ? {
                    onSessionId: (id: string) => { capturedCodexSessionId = id; },
                } : {};
                if (provider === 'claude-code') {
                    if (claudeCodeSessionId) {
                        info(`[claude-code] resuming session=${claudeCodeSessionId}`);
                    } else {
                        info(`[claude-code] new session=${newClaudeSessionId}`);
                    }
                }
                if (provider === 'openai-codex') {
                    if (codexSessionId) {
                        info('[openai-codex] previous response id available, but direct backend has no native resume; continuing with full-context turn');
                    } else {
                        info('[openai-codex] starting new response session');
                    }
                }

                const messageStream = llmProvider.stream(
                    effectiveSystemPrompt,
                    editorMessages,
                    {
                        images: chatImages,
                        thinkingBudget,
                        includeThoughts: provider !== 'openai-codex',
                        codexTextVerbosity: codexTextVerbosity as any,
                        ...claudeSessionOptions,
                        ...codexSessionOptions,
                    },
                );

                // Separador fijo para dividir explicación y JSON.
                // Formato: ---JSON---\n{json}\n---EXPLICACIÓN---\nTexto
                // El JSON va primero para que nunca sea truncado por una explicación larga.
                const SEP = '---JSON---';
                const EXP_SEP = '---EXPLICACIÓN---';
                let buffer = '';
                let expDone = false;
                let sepMatchIdx = -1;
                let sepEndIdx = -1;

                let pendingThought = '';
                let thinkingStarted = false;
                let capturedUsageInfo: { model: string; usage: GeminiUsageMetadata } | null = null;
                for await (const text of messageStream) {
                    // Thinking tokens — emitir en tiempo real (streaming) como lo hace Claude Code
                    if (text.startsWith('\x00THOUGHT\x00')) {
                        const chunk = text.slice('\x00THOUGHT\x00'.length);
                        pendingThought += chunk;
                        // Primer chunk: señalizar inicio del pensamiento
                        if (!thinkingStarted) {
                            thinkingStarted = true;
                            await send({ thinking_start: true });
                        }
                        // Emitir cada chunk en tiempo real para streaming del pensamiento
                        await send({ thinking_delta: chunk });
                        continue;
                    }
                    // Capturar metadata de uso (tokens + costo) del proveedor Gemini API
                    // Solo sobrescribir si el nuevo dato tiene candidatesTokenCount (más completo)
                    if (text.startsWith('\x00USAGE\x00')) {
                        try {
                            const usagePayload = JSON.parse(text.slice('\x00USAGE\x00'.length));
                            if (usagePayload.model && usagePayload.usage) {
                                const hasOutput = typeof usagePayload.usage.candidatesTokenCount === 'number' && usagePayload.usage.candidatesTokenCount > 0;
                                // Sobrescribir si no hay dato previo o si el nuevo tiene output tokens (más completo)
                                if (!capturedUsageInfo || hasOutput) {
                                    capturedUsageInfo = usagePayload;
                                    // Fallback: estimar output tokens si no vienen en el payload
                                    if (!hasOutput && usagePayload.usage.totalTokenCount && usagePayload.usage.promptTokenCount) {
                                        const estimated = usagePayload.usage.totalTokenCount - usagePayload.usage.promptTokenCount;
                                        if (estimated > 0) usagePayload.usage.candidatesTokenCount = estimated;
                                    }
                                    info(`[usage] model=${usagePayload.model} input=${usagePayload.usage.promptTokenCount} output=${usagePayload.usage.candidatesTokenCount} total=${usagePayload.usage.totalTokenCount}`);
                                }
                            }
                        } catch { /* ignorar parse error */ }
                        continue;
                    }
                    // Primer token de contenido real: finalizar bloque de pensamiento
                    if (pendingThought) {
                        await send({ thinking_end: pendingThought });
                        pendingThought = '';
                        thinkingStarted = false;
                    }
                    buffer += text;

                    if (!expDone) {
                        const index = buffer.indexOf(SEP);
                        if (index !== -1) {
                            sepMatchIdx = index;
                            sepEndIdx = index + SEP.length;
                            expDone = true;
                        }
                    }
                }

                // Enviar información de costo de la API de Gemini al frontend
                if (capturedUsageInfo) {
                    const costBreakdown = calculateGeminiCost(capturedUsageInfo.model, capturedUsageInfo.usage);
                    if (costBreakdown) {
                        info(`[cost] ${costBreakdown.model}: ${costBreakdown.inputTokens} in + ${costBreakdown.outputTokens} out = ${costBreakdown.totalCost} ${costBreakdown.currency}`);
                        await send({
                            cost_info: {
                                model: costBreakdown.model,
                                inputTokens: costBreakdown.inputTokens,
                                outputTokens: costBreakdown.outputTokens,
                                cacheHitTokens: costBreakdown.cacheHitTokens,
                                billableInputTokens: costBreakdown.billableInputTokens,
                                inputCost: costBreakdown.inputCost,
                                outputCost: costBreakdown.outputCost,
                                totalCost: costBreakdown.totalCost,
                                currency: costBreakdown.currency,
                            },
                        });
                    }
                }

                // Extraer JSON: entre ---JSON--- y ---EXPLICACIÓN--- (o hasta el final)
                let jsonRaw = '';
                let explanationOverride = '';
                if (sepEndIdx !== -1) {
                    const afterSep = buffer.slice(sepEndIdx);
                    const expSepIdx = afterSep.indexOf(EXP_SEP);
                    if (expSepIdx !== -1) {
                        jsonRaw = afterSep.slice(0, expSepIdx).trim();
                        explanationOverride = afterSep.slice(expSepIdx + EXP_SEP.length).trim();
                    } else {
                        jsonRaw = afterSep.trim();
                    }
                }
                // Strip markdown code fences
                const lowerJsonRaw = jsonRaw.toLowerCase();
                if (lowerJsonRaw.startsWith('```json')) {
                    jsonRaw = jsonRaw.slice('```json'.length).trim();
                } else if (jsonRaw.startsWith('```')) {
                    jsonRaw = jsonRaw.slice(3).trim();
                }
                if (jsonRaw.endsWith('```')) {
                    jsonRaw = jsonRaw.slice(0, -3).trim();
                }
                const jStart = jsonRaw.indexOf('{');
                const jEnd = jsonRaw.lastIndexOf('}');

                // Fallback: si no hay separador, intentar extraer JSON directamente del buffer
                // Esto cubre el caso donde el modelo (claude-code) omite ---JSON--- pero sí produce JSON válido
                if ((sepEndIdx === -1 || jStart === -1 || jEnd === -1) && hasDocument) {
                    const bufferJsonStart = buffer.indexOf('{');
                    const bufferJsonEnd = buffer.lastIndexOf('}');
                    if (bufferJsonStart !== -1 && bufferJsonEnd > bufferJsonStart) {
                        const candidate = buffer.slice(bufferJsonStart, bufferJsonEnd + 1);
                        try {
                            const fallbackParsed = JSON.parse(jsonrepair(sanitizeJsonControlChars(candidate)));
                            if (fallbackParsed && (Array.isArray(fallbackParsed.ops) || fallbackParsed.blocks !== undefined)) {
                                jsonRaw = candidate;
                                sepEndIdx = bufferJsonStart;
                            }
                        } catch { /* no era JSON válido, continuar con retry normal */ }
                    }
                }

                // Si no hay separador ni JSON, el modelo respondió en texto plano → tipo A (consulta)
                if (sepEndIdx === -1 || jStart === -1 || jEnd === -1) {
                    // Auto-retry si el documento existe y es primer intento (Cline: noToolsUsed → feedback → recursive re-call)
                    if (hasDocument && generationAttempt < 2) {
                        await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                        info(`[gen] retry: no JSON separator in ${buffer.length}-char buffer`);
                        const retryTocLines = (blocks ?? []).slice(0, 20).map((b: any, i: number) =>
                            `[${i}] ${b.type} | ${String(b.text ?? b?.metadata?.title ?? '').slice(0, 60)}`
                        );
                        const retryLastIdx = (blocks ?? []).length - 1;
                        retryGenContext = [
                            '',
                            '',
                            '⚠️ [CORRECCIÓN] Tu respuesta anterior no incluyó ---JSON---. Los cambios NO fueron aplicados.',
                            'EN ESTE INTENTO TU RESPUESTA DEBE EMPEZAR ASÍ (sin ningún texto antes):',
                            '---JSON---',
                            `{"ops":[...] o "blocks":null}`,
                            '---EXPLICACIÓN---',
                            'Tu explicación aquí.',
                            '',
                            `Para insertar al final: {"op":"insert","after":${retryLastIdx},"block":{...}}`,
                            '',
                            'ÍNDICE del documento (orientación rápida):',
                            ...retryTocLines,
                        ].join('\n');
                        const retryStep = addStep(chain, { phase: 'reflect', label: 'Reintentando — faltó JSON', detail: 'El modelo omitió la respuesta estructurada', outcome: 'failed' });
                        await send({ reasoning_step: retryStep });
                        continue generationLoop;
                    }
                    // Sin documento o segundo intento: enviar como texto plano (tipo A)
                    await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'ok' } });
                    if (streaming) await send({ delta: buffer });
                    const fullText = buffer.trim();
                    await send({ blocks: null, explanation: fullText });
                } else {
                    let parsed: any;
                    try {
                        const jsonToParse = extractJsonObject(jsonRaw);
                        parsed = robustJsonParse(jsonToParse, jsonrepair);
                    } catch (parseError: any) {
                        console.error('Failed to parse AI JSON response:', {
                            error: parseError.message,
                            position: parseError.position,
                            jsonRawPreview: jsonRaw.slice(0, 500) + '...',
                            bufferLength: buffer.length,
                            sepEndIdx
                        });
                        // Retry: pedir a la IA que corrija el JSON malformado
                        if (hasDocument && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[ERROR] Tu respuesta anterior contenía JSON malformado que no se pudo parsear.',
                                'EN ESTE INTENTO devuelve el JSON corregido. Reglas críticas:',
                                '- Usa \\n (escape) para saltos de línea dentro de strings, NUNCA newlines literales.',
                                '- No uses comillas sin escapar dentro de strings.',
                                '- Verifica que todos los { [ estén cerrados.',
                            ].join('\n');
                            const retryStep = addStep(chain, { phase: 'reflect', label: 'Reintentando — JSON malformado', detail: parseError.message?.slice(0, 80) ?? 'parse error', outcome: 'failed' });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                        // Fallback final: tratar como Tipo A (texto plano)
                        await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'partial' } });
                        if (streaming) await send({ delta: buffer });
                        await send({ blocks: null, explanation: buffer.trim() });
                        return;
                    }

                    const explanation = (explanationOverride || (sepMatchIdx !== -1 ? buffer.slice(0, sepMatchIdx) : null) || parsed.explanation || 'Hecho.').trim();

                    // Emitir nuevas entradas de memoria si la IA las declaró
                    if (Array.isArray(parsed.memory_set) && parsed.memory_set.length > 0) {
                        await send({ memory_set: parsed.memory_set });
                    }

                    // Skill seleccionada por la propia IA (declarada en su JSON)
                    const aiSelectedSkill: string | undefined = typeof parsed.selected_skill === 'string' && parsed.selected_skill.trim()
                        ? parsed.selected_skill.trim()
                        : undefined;
                    const skillRouteStep = addStep(chain, {
                        phase: 'skill_route',
                        label: aiSelectedSkill
                            ? aiSelectedSkill.replace(/_/g, ' ')
                            : 'Editor general',
                        detail: '',
                        toolName: aiSelectedSkill,
                        outcome: 'ok',
                    });
                    await send({ reasoning_step: { ...skillRouteStep, stepIndex: 500 } });

                    // Soporte para el nuevo formato de operaciones quirúrgicas (ops)
                    // La IA devuelve ops[] en lugar del documento completo
                    let finalBlocks: any[] | null = null;
                    let opsWarnings: string[] = [];
                    if (Array.isArray(parsed.ops) && parsed.ops.length > 0 && !sectionInfo) {
                        const riskyRewrite = detectRiskyDeleteInsertRewrite(parsed.ops);
                        if (riskyRewrite && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCION AUTOMATICA: edicion masiva riesgosa bloqueada.]',
                                riskyRewrite,
                                'En este intento conserva los bloques existentes.',
                                'Para reordenar referencias o secciones usa operaciones move sobre los indices actuales.',
                                'Para corregir texto puntual usa patch_text o modify sobre los bloques leidos.',
                                'Despues de editar, verifica el rango afectado con read_blocks antes de cerrar.',
                            ].join('\n');
                            const retryStep = addStep(chain, {
                                phase: 'reflect',
                                label: 'Reintentando - edicion masiva bloqueada',
                                detail: riskyRewrite,
                                outcome: 'failed',
                            });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                        // FN-1: snapshot antes de aplicar ops (historial de versiones)
                        if (sessionId && Array.isArray(blocks) && blocks.length > 0) {
                            snapshotVersion(sessionId, blocks, intentMessage || message || '');
                        }
                        // Aplicar operaciones quirúrgicas sobre el array original
                        // Si el AI declaró ops_are_sequential, activar reindexación de drift
                        const opsResult = applyOps(blocks, parsed.ops, parsed.ops_are_sequential === true);
                        finalBlocks = opsResult.blocks;
                        opsWarnings = opsResult.warnings;

                        // Auto-retry si TODAS las ops fallaron (Cline: consecutive mistake → re-plan)
                        const allOpsFailed = opsWarnings.length > 0 && opsWarnings.length >= parsed.ops.length;
                        // También retry si alguna op falló (frase no encontrada)
                        const someOpsFailed = opsWarnings.length > 0;
                        if ((allOpsFailed || someOpsFailed) && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            // Extraer índices de los bloques objetivo de las ops fallidas
                            const targetIndices = new Set<number>();
                            for (const op of (parsed.ops ?? [])) {
                                if (typeof op.index === 'number' && op.index >= 0) targetIndices.add(op.index);
                                if (typeof op.from === 'number' && op.from >= 0) targetIndices.add(op.from);
                                if (typeof op.to === 'number' && op.to >= 0) targetIndices.add(op.to);
                            }
                            // Leer el contenido REAL de esos bloques para que el editor pueda copiarlo literalmente
                            const targetBlocks = (blocks ?? []).filter((_b: any, i: number) => targetIndices.has(i));
                            const targetLines = targetBlocks.map((b: any, _idx: number) => {
                                const idx = Array.isArray(blocks) ? blocks.indexOf(b) : -1;
                                const text = typeof b?.text === 'string' ? b.text : '';
                                const metaNote = typeof b?.metadata?.note === 'string' ? b.metadata.note : '';
                                const metaTitle = typeof b?.metadata?.title === 'string' ? b.metadata.title : '';
                                return `  [${idx}] ${b.type} | text: "${text.slice(0, 300)}" | metadata.note: "${metaNote.slice(0, 300)}" | metadata.title: "${metaTitle.slice(0, 100)}"`;
                            });
                            retryGenContext = [
                                '\n\n[CORRECCIÓN AUTOMÁTICA: tus ops fallaron — la frase de búsqueda no coincide con el texto real del documento.]',
                                'Motivos de fallo:',
                                ...opsWarnings.map(w => `  - ${w}`),
                                '',
                                'CONTENIDO REAL DE LOS BLOQUES QUE INTENTASTE EDITAR (COPIA LITERALMENTE de aquí el search):',
                                ...targetLines,
                                '',
                                'INSTRUCCIONES PARA ESTE INTENTO:',
                                '1. El texto de arriba es el contenido REAL del documento. TU search DEBE ser una subcadena EXACTA de ese texto.',
                                '2. Si ves "metadata.note: \"Nota. Elaboración propia con datos...\"" usa EXACTAMENTE eso como search, NO "Nota. Elaboración propia." a secas.',
                                '3. Si no ves el texto que buscas en los bloques de arriba, NO inventes operaciones — devuelve blocks:null.',
                                '4. ALTERNATIVA: Si estás intentando corregir citas, referencias o palabras pegadas, NO uses ops manuales. En su lugar, genera ---JSON--- con {"ops": []} y en la siguiente ronda USA las herramientas especializadas: correct_in_text_citations, correct_references o fix_merged_words. Estas herramientas analizan el documento estructuralmente y no requieren frases exactas.',
                            ].join('\n');
                            const retryStep = addStep(chain, { phase: 'reflect', label: 'Reintentando — ops fallidas', detail: `${opsWarnings.length} op(s) omitidas`, outcome: 'failed' });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                    } else if (Array.isArray(parsed.blocks)) {
                        // Formato legacy: la IA devolvió bloques completos
                        if (
                            hasDocument
                            && !sectionInfo
                            && isDangerouslyPartialLegacyBlocks(blocks, parsed.blocks, parsed?.replace_document)
                            && generationAttempt < 2
                        ) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCION AUTOMATICA: devolviste muy pocos bloques para un documento completo.]',
                                `El documento original tiene ${blocks.length} bloques y tu respuesta legacy blocks solo devolvio ${parsed.blocks.length}.`,
                                'Esto puede borrar contenido no relacionado. En este intento usa ops quirurgicas para modificar solo los bloques necesarios.',
                                'Si de verdad necesitas reemplazar todo el documento, devuelve replace_document:true y conserva todo el contenido requerido.',
                            ].join('\n');
                            const retryStep = addStep(chain, {
                                phase: 'reflect',
                                label: 'Reintentando - salida parcial',
                                detail: `blocks legacy parcial: ${parsed.blocks.length}/${blocks.length}`,
                                outcome: 'failed',
                            });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                        finalBlocks = parsed.blocks;
                        // Si fue un edit de sección, parchar los bloques devueltos en el documento completo
                        if (finalBlocks && sectionInfo) {
                            finalBlocks = [
                                ...blocks.slice(0, sectionInfo.start),
                                ...finalBlocks,
                                ...blocks.slice(sectionInfo.end + 1),
                            ];
                        }
                    }

                    // Anti-alucinacion: detectar cuando la IA dice que hizo cambios pero no emitio ops ni blocks
                    if (!finalBlocks && !Array.isArray(parsed.ops) && hasDocument && generationAttempt < 2) {
                        const changeWords = /\b(modifiqu[ée]|cambi[ée]|reemplac[ée]|actualic[ée]|correg[ií]|agregu[ée]|insert[ée]|elimin[ée]|edit[ée]|aplic[ée]|ajust[ée])\b/i;
                        if (changeWords.test(explanation)) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCION AUTOMATICA: tu explicacion describe cambios pero no emitiste operaciones.]',
                                'Dijiste que hiciste modificaciones en la explicacion, pero devolviste blocks:null y sin ops.',
                                'En este intento DEBES emitir las operaciones quirurgicas (ops) correspondientes a los cambios que describiste.',
                                'Usa replace_text o patch_text con frases exactas del documento (copia el texto literal del CONTEXTO DE LECTURA).',
                                'Si los cambios son correcciones de citas, referencias o palabras pegadas, mejor genera {"ops": []} y en la siguiente ronda usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words).',
                                'Si realmente no necesitas hacer cambios, no menciones modificaciones en la explicacion.',
                            ].join('\n');
                            const retryStep = addStep(chain, { phase: 'reflect', label: 'Reintentando - alucinacion', detail: 'La explicacion describe cambios pero no hay ops', outcome: 'failed' });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                    }

                    if (finalBlocks) {
                        // SE ELIMINA LA ENFORZAMIENTO GLOBAL: Esto prevenía citas narrativas solicitadas por el usuario.
                        // Ahora solo se aplicará si el usuario usa la herramienta explícita.
                        // const enforcedParenthetical = enforceParentheticalInTextCitations(finalBlocks);
                        // finalBlocks = enforcedParenthetical.blocks;

                        // Reemplazar tokens __ATTACHED_IMAGE_N__ / __EXISTING_IMG_N__ con base64 real
                        // Pasa los bloques originales (pre-op) para recuperar srcs de imágenes existentes
                        finalBlocks = resolveImageTokens(finalBlocks, chatImages, Array.isArray(blocks) ? blocks : undefined);

                        const noBlockChanges = Array.isArray(blocks) && JSON.stringify(finalBlocks) === JSON.stringify(blocks);
                        const explicitNoChangesNeeded = parsed?.no_changes_needed === true;
                        if (noBlockChanges && !explicitNoChangesNeeded && hasDocument && taskType !== 'general_query' && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCION AUTOMATICA: devolviste un documento sin cambios para una solicitud editorial.]',
                                'La respuesta anterior no inserto, modifico ni elimino ningun bloque.',
                                'En este intento debes aplicar la instruccion del usuario con ops quirurgicas, o devolver blocks:null con no_changes_needed:true si realmente no hay nada que cambiar.',
                                `Si debes insertar contenido al final, usa: {"op":"insert","after":${Math.max(0, (blocks?.length ?? 1) - 1)},"block":{...}}`,
                                'Si debes insertar antes de Referencias, usa el indice del Heading1 "Referencias" mostrado en el documento o en el contexto de lectura.',
                            ].join('\n');
                            const retryStep = addStep(chain, { phase: 'reflect', label: 'Reintentando - sin cambios', detail: 'La salida era identica al documento original', outcome: 'failed' });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                    }

                    // Garantía de longitud para redacción larga: si queda corto, forzar una segunda pasada de expansión.
                    if (finalBlocks && aiLongFormPlan && longFormDraftContext) {
                        const targetWords = aiLongFormPlan.totalWords;
                        const minAcceptedWords = Math.round(targetWords * 0.8);
                        const currentWords = countWordsInBlocks(finalBlocks);

                        if (currentWords < minAcceptedWords) {
                            await send({
                                thought: `La salida quedó corta (${currentWords}/${targetWords} palabras). Forzando expansión automática para cumplir extensión.`,
                            });

                            const expansionPrompt = [
                                'Expande el documento para cumplir la extensión solicitada por el usuario.',
                                `Meta de palabras: ${targetWords}. Mínimo aceptable: ${minAcceptedWords}.`,
                                `Palabras actuales aproximadas: ${currentWords}.`,
                                `Instrucción del usuario: ${intentMessage}`,
                                longFormDraftContext,
                                'BLOQUES ACTUALES (JSON):',
                                JSON.stringify(finalBlocks),
                                'Reglas:',
                                '- Mantén APA 7 en tipos de bloque.',
                                '- No resumas. No elimines contenido útil existente.',
                                '- Amplía desarrollo argumental con coherencia y continuidad temática.',
                                '- Devuelve SOLO JSON puro con formato: {"blocks":[...]}.',
                            ].join('\n\n');

                            try {
                                const expandedRaw = await generateWithProvider({
                                    provider,
                                    prompt: expansionPrompt,
                                    systemPrompt: findSkill('content_expander')?.body ?? 'Eres un redactor académico APA 7. Responde únicamente JSON válido con bloques completos.',
                                    apiKey: bodyApiKey as string | undefined,
                                    githubToken: githubToken as string | undefined,
                                    copilotModel: copilotModel as string | undefined,
                                    copilotReasoningEffort: copilotReasoningEffort as string | undefined,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    claudeCodePath: claudeCodePath as string | undefined,
                                    claudeCodeModel: claudeCodeModel as string | undefined,
                                });

                                const expandedJson = parseJsonObject(expandedRaw);
                                const expandedBlocks = Array.isArray(expandedJson?.blocks) ? expandedJson.blocks : null;
                                if (expandedBlocks) {
                                    const expandedWordCount = countWordsInBlocks(expandedBlocks);
                                    if (expandedWordCount > currentWords) {
                                        finalBlocks = resolveImageTokens(expandedBlocks, chatImages, Array.isArray(blocks) ? blocks : undefined);
                                        await send({ thought: `Expansión aplicada: ${expandedWordCount} palabras aproximadas.` });
                                    }
                                }
                            } catch (expansionError) {
                                warn('long-form expansion pass failed:', expansionError);
                            }
                        }
                    }

                    // ── Verificación sincrónica de los bloques generados ────────────────────
                    if (finalBlocks && editScope === 'references' && !sectionInfo) {
                        const opCount = Array.isArray(parsed?.ops) ? parsed.ops.length : 0;
                        const referenceScopeAnalysis = analyzeReferenceScopeEdit(blocks ?? [], finalBlocks ?? [], opCount);
                        if (referenceScopeAnalysis.tooBroad && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCIÓN AUTOMÁTICA: tu edición de referencias afectó demasiados bloques del documento.]',
                                `Diagnóstico: ${referenceScopeAnalysis.detail}`,
                                'En este intento debes limitarte a la bibliografía existente.',
                                'Reglas obligatorias:',
                                '- Modifica solo bloques Reference o URLs dentro de referencias.',
                                '- No reescribas el documento completo.',
                                '- Si solo cambia una URL dentro de una referencia, usa patch_text o modify sobre ese bloque puntual.',
                                '- No cambies párrafos, headings ni secciones fuera de References.',
                            ].join('\n');
                            const retryStep = addStep(chain, {
                                phase: 'reflect',
                                label: 'Reintentando — alcance excesivo',
                                detail: referenceScopeAnalysis.detail,
                                outcome: 'failed',
                            });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                    }

                    if (finalBlocks && editScope === 'references') {
                        const suspiciousUrlChanges = analyzeReferenceUrlDomainChanges({
                            originalBlocks: blocks ?? [],
                            finalBlocks: finalBlocks ?? [],
                            verifyContext,
                            evidenceText: `${webContext}\n${toolContextStr}`,
                        });
                        if (suspiciousUrlChanges.suspicious && generationAttempt < 2) {
                            await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'failed' } });
                            retryGenContext = [
                                '\n\n[CORRECCIÓN AUTOMÁTICA: cambiaste una URL de referencia por un dominio sospechoso o no respaldado.]',
                                `Diagnóstico: ${suspiciousUrlChanges.detail}`,
                                'Reglas obligatorias para este reintento:',
                                '- No sustituyas una URL cuyo dominio original ya estaba activo, salvo evidencia externa inequívoca del mismo recurso.',
                                '- No cambies a un dominio que no aparezca en la evidencia obtenida por check_link_connectivity/web_search/verify_reference_content_APA7.',
                                '- Si la URL original ya funcionaba, consérvala.',
                                '- Si necesitas corregir una referencia, cambia solo el bloque puntual afectado.',
                            ].join('\n');
                            const retryStep = addStep(chain, {
                                phase: 'reflect',
                                label: 'Reintentando — URL sospechosa',
                                detail: suspiciousUrlChanges.detail,
                                outcome: 'failed',
                            });
                            await send({ reasoning_step: retryStep });
                            continue generationLoop;
                        }
                    }

                    if (finalBlocks) {
                        await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'ok' } });
                        const verificationData = verifyGeneratedBlocks(
                            blocks ?? [],
                            finalBlocks ?? [],
                            editScope,
                            Array.isArray(parsed?.ops) ? parsed.ops : null,
                        );

                        const verifyStep = addStep(chain, {
                            phase: 'verify',
                            label: verificationData.passed ? 'Verificación completada' : 'Verificación con advertencias',
                            detail: verificationData.checks.map(c => `${c.name}: ${c.result}`).join(' | '),
                            outcome: verificationData.passed ? 'ok' : 'partial',
                        });
                        await send({ reasoning_step: verifyStep });
                        await send({ verification_result: verificationData });
                    }

                    // ── Verificación AI asíncrona (fire-and-forget) para ediciones de alto riesgo ──
                    // Inspirado en el patrón VerificationAgent de Claude Code.
                    // No bloquea la respuesta principal; el resultado llega como evento SSE adicional.
                    if (finalBlocks && shouldVerifyEdit(editScope, Array.isArray(parsed?.ops) ? parsed.ops.length : 0)) {
                        verifyEditWithAi({
                            originalBlocks: blocks ?? [],
                            finalBlocks: finalBlocks ?? [],
                            userMessage: intentMessage || effectiveMessage,
                            editScope,
                            opCount: Array.isArray(parsed?.ops) ? parsed.ops.length : 0,
                            callModel: callModelForSummary,
                        }).then(result => {
                            if (!result.passed && result.issues.length > 0) {
                                send({ verification_ai: result }).catch(() => { });
                            }
                        }).catch(() => { });
                    }

                    // ── Paso de reflexión final ─────────────────────────────────────────────
                    if (!finalBlocks) {
                        await send({ reasoning_step: { ...generationStep, status: 'completed', outcome: 'ok' } });
                    }

                    const changedBlockCount = finalBlocks
                        ? Array.from({ length: Math.max((blocks ?? []).length, finalBlocks.length) })
                            .filter((_, i) => JSON.stringify((blocks ?? [])[i] ?? null) !== JSON.stringify(finalBlocks[i] ?? null))
                            .length
                        : 0;
                    const opsCount = Array.isArray(parsed?.ops) ? parsed.ops.length : changedBlockCount;
                    const reflectDetail = finalBlocks
                        ? `${opsCount} operación${opsCount !== 1 ? 'es' : ''} aplicada${opsCount !== 1 ? 's' : ''} al documento`
                        : 'Respuesta generada sin modificar el documento';
                    const legacyBlocksReflectDetail = finalBlocks && !Array.isArray(parsed?.ops)
                        ? `${changedBlockCount} bloque${changedBlockCount !== 1 ? 's' : ''} cambiado${changedBlockCount !== 1 ? 's' : ''} (total: ${finalBlocks.length})`
                        : null;
                    const reflectStep = addStep(chain, {
                        phase: 'reflect',
                        label: finalBlocks ? 'Cambios aplicados' : 'Sin cambios necesarios',
                        detail: legacyBlocksReflectDetail ?? reflectDetail,
                        outcome: 'ok',
                    });
                    await send({ reasoning_step: reflectStep });

                    // Extraer IDs de comentarios relacionados que la IA resolvió
                    const resolvedCommentIds: string[] = Array.isArray(parsed.resolved_comment_ids)
                        ? parsed.resolved_comment_ids.filter((v: unknown) => typeof v === 'string')
                        : [];

                    // Extraer comentarios nuevos generados por la IA (add_comments)
                    const newComments: Array<{ text: string; blockIndices: number[]; selection: string }> =
                        Array.isArray(parsed.new_comments)
                            ? parsed.new_comments.filter((c: unknown) => c && typeof c === 'object')
                            : [];

                    // Extraer comentarios editados por la IA (edit_comments)
                    const editedComments: Array<{ id: string; text: string }> =
                        Array.isArray(parsed.edited_comments)
                            ? parsed.edited_comments.filter((c: any) => c && typeof c === 'object' && typeof c.id === 'string' && typeof c.text === 'string')
                            : [];

                    // Incluir warnings de ops fallidas en el explanation para que el AI lo vea en el siguiente turno
                    const warningsSuffix = opsWarnings.length > 0
                        ? `\n\n⚠️ Ops no aplicadas. Si son correcciones de citas, referencias o palabras pegadas, usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words) en lugar de ops manuales. Si es otro tipo de cambio, usa search_document para localizar los bloques correctos:\n${opsWarnings.map(w => `- ${w}`).join('\n')}`
                        : '';
                    const finalExplanation = reviewOnly
                        ? formatReviewReportForChat(normalizeSpacing(appendVerificationLimitations(explanation, pendingVerificationItems)))
                        : normalizeSpacing(appendVerificationLimitations(explanation, pendingVerificationItems));

                    await send({
                        blocks: finalBlocks ? normalizeBlocksSpacing(finalBlocks) : null,
                        explanation: finalExplanation + warningsSuffix,
                        ...(resolvedCommentIds.length > 0 ? { resolvedCommentIds } : {}),
                        ...(newComments.length > 0 ? { newComments } : {}),
                        ...(editedComments.length > 0 ? { editedComments } : {}),
                        ...(opsWarnings.length > 0 ? { opsWarnings } : {}),
                    });
                }

                if (capturedClaudeSessionId) {
                    await send({ claude_session_id: capturedClaudeSessionId });
                }
                if (capturedCodexSessionId) {
                    await send({ codex_session_id: capturedCodexSessionId });
                }

                break generationLoop; // Generación exitosa — salir del retry loop
            } // end generationLoop while

        } catch (err: any) {
            if (isStreamAbortError(err) || streamAborted) {
                streamAborted = true;
                return;
            }
            const kind = classifyError(err);
            if (kind === 'timeout') {
                warn('Timeout in chat-edit:', err);
            } else {
                console.error('Error in chat-edit:', err);
            }
            if (kind === 'rate_limit') {
                const errorMessage = String(err?.message ?? '');
                let waitSec = typeof err?.retryAfter === 'number'
                    ? Math.max(1, Math.ceil(err.retryAfter))
                    : 15;
                for (let i = 0; i < errorMessage.length; i++) {
                    if (errorMessage[i] < '0' || errorMessage[i] > '9') continue;
                    let j = i;
                    while (j < errorMessage.length && errorMessage[j] >= '0' && errorMessage[j] <= '9') j++;
                    if (j < errorMessage.length && (errorMessage[j] === 's' || errorMessage[j] === 'S')) {
                        waitSec = Number(errorMessage.slice(i, j)) + 2;
                        break;
                    }
                    i = j;
                }
                try {
                    await send({ error: 'rate_limit', waitSeconds: waitSec });
                } catch (sendError) {
                    if (!isStreamAbortError(sendError)) throw sendError;
                    streamAborted = true;
                }
            } else if (kind === 'timeout') {
                try {
                    await send({
                        error: 'timeout',
                        message: 'La solicitud tardó demasiado. Intenta de nuevo o reduce el alcance del pedido.',
                    });
                } catch (sendError) {
                    if (!isStreamAbortError(sendError)) throw sendError;
                    streamAborted = true;
                }
            } else {
                try {
                    await send({ error: err.message ?? 'Error interno del servidor.' });
                } catch (sendError) {
                    if (!isStreamAbortError(sendError)) throw sendError;
                    streamAborted = true;
                }
            }
        } finally {
            if (!streamAborted) {
                try { await writer.close(); } catch { /* ya cerrado por abort */ }
            }
        }
    })();

    return new Response(stream.readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
