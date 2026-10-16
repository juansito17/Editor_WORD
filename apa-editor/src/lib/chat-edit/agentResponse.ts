import { warn } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import { applyOps, normalizeBlocksSpacing } from '@/lib/document-ops/applyOps';
import { normalizeSpacingForProvider } from '@/lib/normalizeSpacing';
import { snapshotVersion } from '@/lib/documentVersionStore';
import { ensureBlockIds } from '@/lib/blockIds';
import { appendUnusedReferencesDetails } from './reviewReportUtils';
import { fixMarkdownTablesInText, isDangerouslyPartialLegacyBlocks } from './responseFormatting';
import { detectRiskyDeleteInsertRewrite } from './toolStepPresentation';
import { splitFinalResponse } from './finalResponseParsing';
import { resolveOpsAreSequential } from './opsContract';
import type { AgentLoopResult } from './agentLoop';
import type { AgentSessionOutputs } from './agentSessionTools';

/**
 * Turns the agent's last message into the final SSE payload: the answer text,
 * the document when tools changed it, and the session outputs (comments,
 * preferences). The answer is Markdown; a model that still answers with the
 * older ---JSON--- contract is understood too, so its ops are not lost.
 */

export function stripInternalToolOutput(text: string): string {
    const kept: string[] = [];
    let skippingToolBlock = false;
    for (const line of text.split('\n')) {
        // Only the banner the tools print ("━━━ HERRAMIENTA: name ━━━"), not prose that mentions the word.
        if (/^\s*━+\s*HERRAMIENTA:/.test(line)) {
            skippingToolBlock = true;
            continue;
        }
        if (skippingToolBlock) {
            const trimmed = line.trim();
            const lower = trimmed.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
            if (lower.startsWith('resultado:') || lower.startsWith('explicacion:')) {
                kept.push(trimmed.slice(trimmed.indexOf(':') + 1).trim());
            }
            if (isToolSeparatorLine(trimmed)) skippingToolBlock = false;
            continue;
        }
        kept.push(line);
    }
    return kept.join('\n').trim();
}

function isToolSeparatorLine(line: string): boolean {
    return line.length >= 8 && !line.includes(':') && !/[0-9A-Za-z]/.test(line);
}

export function cleanAnswerText(text: string, provider?: string): string {
    return normalizeSpacingForProvider(fixMarkdownTablesInText(stripInternalToolOutput(text)), provider);
}

interface LegacyAnswer {
    explanation: string;
    parsed: Record<string, any>;
}

/** Recognizes an answer written in the ---JSON--- / ---EXPLICACIÓN--- contract. */
export function parseLegacyAnswer(text: string): LegacyAnswer | null {
    const { jsonRaw, explanationText } = splitFinalResponse(text);
    const candidate = jsonRaw || (text.trim().startsWith('{') ? text.trim() : '');
    if (!candidate) {
        return explanationText ? { explanation: explanationText, parsed: {} } : null;
    }
    try {
        const parsed = robustJsonParse(extractJsonObject(candidate), jsonrepair);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const known = ['ops', 'blocks', 'explanation', 'memory_set', 'new_comments'].some(key => key in parsed);
        if (!jsonRaw && !known) return null;
        return {
            explanation: explanationText || (typeof parsed.explanation === 'string' ? parsed.explanation : ''),
            parsed,
        };
    } catch (err: any) {
        warn(`[agent] respuesta JSON no interpretable: ${err?.message ?? err}`);
        return explanationText ? { explanation: explanationText, parsed: {} } : null;
    }
}

/** Applies the document part of a legacy JSON answer. Returns the new blocks, or null if unchanged. */
function applyLegacyDocumentChanges(params: {
    parsed: Record<string, any>;
    blocks: any[];
    hasDocument: boolean;
    sessionId?: string;
    snapshotMessage: string;
    notes: string[];
}): any[] | null {
    const { parsed, blocks } = params;
    if (Array.isArray(parsed.ops) && parsed.ops.length > 0) {
        const risky = detectRiskyDeleteInsertRewrite(parsed.ops);
        if (risky) {
            params.notes.push(risky);
            return null;
        }
        if (params.sessionId && blocks.length > 0) void snapshotVersion(params.sessionId, blocks, params.snapshotMessage);
        const result = applyOps(blocks, parsed.ops, resolveOpsAreSequential(parsed));
        if (result.warnings.length > 0) {
            params.notes.push(`Algunas operaciones no se aplicaron:\n${result.warnings.map((w: string) => `- ${w}`).join('\n')}`);
        }
        // Blocks the model inserted in its final answer are addressable from the next request on.
        return (result.appliedCount ?? 0) > 0 ? ensureBlockIds(result.blocks) : null;
    }
    if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
        if (params.hasDocument && isDangerouslyPartialLegacyBlocks(blocks, parsed.blocks, parsed.replace_document)) {
            params.notes.push(`Se bloqueó una salida parcial: el modelo devolvió ${parsed.blocks.length} de ${blocks.length} bloques.`);
            return null;
        }
        if (params.sessionId && blocks.length > 0) void snapshotVersion(params.sessionId, blocks, params.snapshotMessage);
        return ensureBlockIds(parsed.blocks);
    }
    return null;
}

function collectLegacySessionOutputs(parsed: Record<string, any>, outputs: AgentSessionOutputs): void {
    if (Array.isArray(parsed.memory_set)) {
        for (const entry of parsed.memory_set) {
            if (entry?.key && entry?.value) outputs.memory.push({ key: String(entry.key), value: String(entry.value), category: entry.category });
        }
    }
    if (Array.isArray(parsed.new_comments)) outputs.newComments.push(...parsed.new_comments);
    if (Array.isArray(parsed.edited_comments)) outputs.editedComments.push(...parsed.edited_comments);
    if (Array.isArray(parsed.resolved_comment_ids)) outputs.resolvedCommentIds.push(...parsed.resolved_comment_ids.map(String));
}

export async function sendAgentFinalResponse(params: {
    result: AgentLoopResult;
    blocks: any[];
    blocksModified: boolean;
    hasDocument: boolean;
    /** Plan mode: the answer never changes the document. */
    readOnly: boolean;
    provider?: string;
    sessionId?: string;
    snapshotMessage: string;
    sessionOutputs: AgentSessionOutputs;
    furSummary?: { deletedCount: number; total: number; details: string[] } | null;
    /** Set when the turn stopped before finishing: what it already did, for the turn that continues it. */
    resumeSummary?: string;
    /** Replaces image tokens with the image data before the blocks leave the server. */
    resolveImages?: (blocks: any[]) => Promise<any[]>;
    send: (data: object) => Promise<void>;
}): Promise<void> {
    const notes: string[] = [];
    let answer = params.result.text;
    let blocks: any[] | null = params.blocksModified ? params.blocks : null;
    let noChangesNeeded = false;

    const legacy = parseLegacyAnswer(answer);
    if (legacy) {
        answer = legacy.explanation;
        noChangesNeeded = legacy.parsed.no_changes_needed === true;
        collectLegacySessionOutputs(legacy.parsed, params.sessionOutputs);
        if (!params.readOnly) {
            const changed = applyLegacyDocumentChanges({
                parsed: legacy.parsed,
                blocks: params.blocks,
                hasDocument: params.hasDocument,
                sessionId: params.sessionId,
                snapshotMessage: params.snapshotMessage,
                notes,
            });
            if (changed) blocks = changed;
        }
    }

    if (params.result.exitReason === 'interrupted') {
        notes.push(`El modelo dejó de responder antes de terminar (${params.result.interruption ?? 'error del proveedor'}). Se conservaron los cambios que ya había aplicado; revísalos y pulsa «Continuar» para retomar sin repetirlos.`);
    }
    if (params.result.exitReason === 'turn_limit') {
        notes.push('La tarea alcanzó el límite de pasos y puede haber quedado incompleta.');
    }
    if (params.result.unresolvedEditWarnings.length > 0) {
        notes.push(`Hubo operaciones de edición que no se aplicaron:\n${params.result.unresolvedEditWarnings.map(w => `- ${w}`).join('\n')}`);
    }

    let explanation = cleanAnswerText(answer, params.provider);
    if (!explanation) {
        explanation = blocks
            ? 'Apliqué los cambios en el documento.'
            : 'No obtuve respuesta del modelo. Intenta de nuevo.';
    }
    explanation = appendUnusedReferencesDetails(explanation, params.furSummary ?? null);
    if (notes.length > 0) explanation += `\n\n${notes.map(note => `⚠️ ${note}`).join('\n\n')}`;

    const outputs = params.sessionOutputs;
    if (outputs.memory.length > 0) await params.send({ memory_set: outputs.memory });
    if (noChangesNeeded) await params.send({ plan_no_changes: true });

    if (blocks && params.resolveImages) blocks = await params.resolveImages(blocks);
    await params.send({
        blocks: blocks ? normalizeBlocksSpacing(blocks, params.provider) : null,
        explanation,
        ...(outputs.resolvedCommentIds.length > 0 ? { resolvedCommentIds: outputs.resolvedCommentIds } : {}),
        ...(outputs.newComments.length > 0 ? { newComments: outputs.newComments } : {}),
        ...(outputs.editedComments.length > 0 ? { editedComments: outputs.editedComments } : {}),
        ...(params.resumeSummary ? { resume: { summary: params.resumeSummary } } : {}),
    });
}
