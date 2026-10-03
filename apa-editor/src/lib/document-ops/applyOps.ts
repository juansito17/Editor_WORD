import { info, warn } from '@/lib/logger';
import { isReferenceSemanticBlock as isExplicitReferenceSemanticBlock } from '@/lib/semanticBlockType';
import {
    normalizeDecimalCommaSpacing as normalizeSharedDecimalCommaSpacing,
    normalizeSpacing as normalizeSharedSpacing,
    buildDecimalCommaFlexibleRegex,
} from '@/lib/normalizeSpacing';

function normalizeTextForMatching(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

export function normalizeUnicode(text: string): string {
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

export function extractBlockTextForSearch(obj: any): string {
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
export function normalizeSpacing(text: string): string {
    return normalizeSharedSpacing(text);
}

export const normalizeSpacingForTest = normalizeSpacing;
export const normalizeBlocksSpacingForTest = normalizeBlocksSpacing;

export function normalizeDocumentSpacingText(text: string): string {
    return normalizeSharedDecimalCommaSpacing(text);
}

export function normalizeDocumentSpacingBlocks(blocks: any[]): { blocks: any[]; changedCount: number } {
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

export function isDecimalCommaSpacingPatch(search: string, replace: string): boolean {
    const decimalTokenRe = /\d+,\s*\d+\s*%?/gu;
    const searchTokens = Array.from(search.matchAll(decimalTokenRe), match => normalizeDocumentSpacingText(match[0]).replace(/\s+/g, ''));
    const replaceTokens = Array.from(replace.matchAll(decimalTokenRe), match => normalizeDocumentSpacingText(match[0]).replace(/\s+/g, ''));
    if (searchTokens.length === 0 || replaceTokens.length === 0) return false;
    return searchTokens.length === replaceTokens.length && searchTokens.every((token, index) => token === replaceTokens[index]);
}

/**
 * Preserve the model's blocks verbatim at the terminal boundary.
 *
 * Text normalization remains available through the explicit
 * `normalize_decimal_commas` editing operation. Applying it implicitly based
 * on a provider would alter content after the model has made its decision.
 */
export function normalizeBlocksSpacing(blocks: any[], _provider?: string): any[] {
    return blocks;
}


/**
 * Ajusta índices de ops `modify`, `delete` e `insert` para compensar el drift
 * causado por inserciones/borrados anteriores en la misma respuesta del AI.
 *
 * El AI genera todos los índices relativos al snapshot que vio (pre-ops).
 * Cuando una op `insert` o `delete` desplaza el array, las ops siguientes
 * que usan índices fijos apuntarán a los bloques equivocados.
 *
 * No aplica cuando el AI declara `ops_are_sequential: true` en su JSON,
 * indicando que los indices ya dependen de las operaciones anteriores.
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
            return { ...op, from: adjustedFrom, to: adjustedTo, originalFrom: op.from };
        }
        if (op.op === 'sort_references' && Array.isArray(op.indices)) {
            return {
                ...op,
                indices: op.indices.map((idx: unknown) => (
                    typeof idx === 'number' ? transformIndex(idx + offset) : idx
                )),
            };
        }
        return op;
    });
}

export const isReferenceSemanticBlock = isExplicitReferenceSemanticBlock;

export function findBibliographyStartIndex(blocks: any[]): number {
    const firstReferenceIndex = blocks.findIndex(isReferenceSemanticBlock);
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

export function referenceBlockHasLocator(block: any): boolean {
    if (!isReferenceSemanticBlock(block)) return true;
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
    if (!isReferenceSemanticBlock(block)) return [];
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

export function isDuplicateReferenceInsert(blocks: any[], block: any): boolean {
    if (!isReferenceSemanticBlock(block)) return false;
    const nextKeys = getReferenceDuplicateKeys(block);
    if (nextKeys.length === 0) return false;
    const existingKeys = new Set(
        blocks
            .filter(isReferenceSemanticBlock)
            .flatMap(getReferenceDuplicateKeys),
    );
    return nextKeys.some(key => existingKeys.has(key));
}

export function wouldRemoveReferenceLocator(originalBlock: any, nextBlock: any): boolean {
    return isReferenceSemanticBlock(originalBlock)
        && referenceBlockHasLocator(originalBlock)
        && !referenceBlockHasLocator(nextBlock);
}

export function getReferenceSortKey(block: any): string {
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

/** A displayed section number ("3.2.1 ") the model may copy together with a heading shown with automatic numbering. */
const DISPLAYED_SECTION_NUMBER_RE = /^\s*\d+(?:\.\d+)*\.?\s+(?=\S)/;

/**
 * Index of the heading whose text equals `heading`. When no heading matches
 * exactly, a leading displayed section number is dropped and the remainder
 * must identify exactly one heading; the match never guesses between several.
 */
function findHeadingStart(blocks: any[], heading: string, isHeading: (block: any) => boolean): number {
    const matchesText = (wanted: string) => blocks
        .map((block, index) => (isHeading(block) && normalizeTextForMatching(String(block?.text ?? '')) === wanted ? index : -1))
        .filter(index => index !== -1);
    const exact = matchesText(normalizeTextForMatching(heading));
    if (exact.length > 0) return exact[0];
    if (!DISPLAYED_SECTION_NUMBER_RE.test(heading)) return -1;
    const withoutNumber = normalizeTextForMatching(heading.replace(DISPLAYED_SECTION_NUMBER_RE, ''));
    if (!withoutNumber) return -1;
    const candidates = matchesText(withoutNumber);
    return candidates.length === 1 ? candidates[0] : -1;
}

export function findSectionByHeading(blocks: any[], heading: unknown): { start: number; end: number; level: number } | null {
    if (typeof heading !== 'string' || !heading.trim()) return null;
    const start = findHeadingStart(blocks, heading, block => headingLevel(block) !== null);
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

export function findHeadingIndex(blocks: any[], heading: unknown): number {
    if (typeof heading !== 'string' || !heading.trim()) return -1;
    return findHeadingStart(blocks, heading, block => headingLevel(block) !== null);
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

export function summarizeApplyOpResults(results?: ApplyOpResult[]): string {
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
    const valid = opsAreSequential === true ? rawOps : reindexOps(rawOps);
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
    const failClosedAndRecord = (op: any, message: string, affectedBlocks: number[] = []) => {
        warnings.push(message);
        warn('applyOps', message);
        record(op, 'failed', message, affectedBlocks);
    };

    for (const op of valid) {
        if (op.op === 'sort_references') {
            const referenceIndices = result
                .map((block, index) => isReferenceSemanticBlock(block) ? index : -1)
                .filter(index => index >= 0);

            const declaresSourceIds = Object.prototype.hasOwnProperty.call(op, 'sourceIds');
            const declaresIndices = Object.prototype.hasOwnProperty.call(op, 'indices');
            if (declaresSourceIds === declaresIndices) {
                failClosedAndRecord(
                    op,
                    'Op sort_references: declara exactamente uno de sourceIds o indices con el orden completo decidido por el modelo. Documento conservado.',
                    referenceIndices,
                );
                continue;
            }
            if (referenceIndices.length < 2) {
                record(op, 'skipped', 'No hay suficientes bloques de referencia para ordenar.', referenceIndices);
                warnings.push('Op sort_references: no hay suficientes bloques de referencia para ordenar. Op omitida.');
                continue;
            }

            let explicitlyOrderedReferences: any[] | null = null;
            if (declaresSourceIds) {
                if (!Array.isArray(op.sourceIds)
                    || op.sourceIds.length !== referenceIndices.length
                    || op.sourceIds.some((sourceId: unknown) => typeof sourceId !== 'string' || !sourceId.trim())) {
                    failClosedAndRecord(
                        op,
                        `Op sort_references: sourceIds debe contener ${referenceIndices.length} identificadores no vacios. Documento conservado.`,
                        referenceIndices,
                    );
                    continue;
                }

                const requestedSourceIds = op.sourceIds.map((sourceId: string) => sourceId.trim());
                const sourceEntries = referenceIndices.map(index => ({
                    index,
                    block: result[index],
                    sourceId: typeof result[index]?.metadata?.sourceId === 'string'
                        ? result[index].metadata.sourceId.trim()
                        : '',
                }));
                const declaredSourceIds = sourceEntries.map(entry => entry.sourceId);
                const requestedUnique = new Set(requestedSourceIds);
                const declaredUnique = new Set(declaredSourceIds);
                const isExactPermutation = requestedUnique.size === referenceIndices.length
                    && declaredUnique.size === referenceIndices.length
                    && !declaredSourceIds.includes('')
                    && requestedSourceIds.every((sourceId: string) => declaredUnique.has(sourceId));
                if (!isExactPermutation) {
                    failClosedAndRecord(
                        op,
                        'Op sort_references: sourceIds debe ser una permutacion exacta de los metadata.sourceId unicos de todas las referencias. Documento conservado.',
                        referenceIndices,
                    );
                    continue;
                }
                const blockBySourceId = new Map(sourceEntries.map(entry => [entry.sourceId, entry.block]));
                explicitlyOrderedReferences = requestedSourceIds.map((sourceId: string) => blockBySourceId.get(sourceId));
            } else {
                if (!Array.isArray(op.indices)
                    || op.indices.length !== referenceIndices.length
                    || op.indices.some((index: unknown) => !Number.isSafeInteger(index))) {
                    failClosedAndRecord(
                        op,
                        `Op sort_references: indices debe contener ${referenceIndices.length} indices enteros. Documento conservado.`,
                        referenceIndices,
                    );
                    continue;
                }
                const requestedIndices = op.indices as number[];
                const referenceIndexSet = new Set(referenceIndices);
                const isExactPermutation = new Set(requestedIndices).size === referenceIndices.length
                    && requestedIndices.every(index => referenceIndexSet.has(index));
                if (!isExactPermutation) {
                    failClosedAndRecord(
                        op,
                        'Op sort_references: indices debe ser una permutacion exacta de los indices actuales de todas las referencias. Documento conservado.',
                        referenceIndices,
                    );
                    continue;
                }
                explicitlyOrderedReferences = requestedIndices.map(index => result[index]);
            }

            const orderedReferences = explicitlyOrderedReferences;
            if (!orderedReferences) {
                failClosedAndRecord(op, 'Op sort_references: no se pudo resolver el orden explicito. Documento conservado.', referenceIndices);
                continue;
            }
            const changed = referenceIndices.some((index, position) => result[index] !== orderedReferences[position]);
            if (!changed) {
                record(op, 'skipped', 'Las referencias ya coinciden con el orden explicito solicitado.', referenceIndices);
                warnings.push('Op sort_references: las referencias ya coinciden con el orden explicito solicitado. Op omitida.');
                continue;
            }
            referenceIndices.forEach((index, position) => {
                result[index] = orderedReferences[position];
            });
            appliedCount++;
            record(op, 'applied', `Orden explicito de referencias aplicado (${referenceIndices.length}).`, referenceIndices);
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
            const insertAt = typeof op.before_heading === 'string' ? rawTarget : rawTarget + 1;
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
            const insertAt = op.op === 'insert_before_section' ? target.start : target.end + 1;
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
                        const w = `Op modify[${op.index}]: la referencia perderá una URL o DOI verificable; se aplica según la decisión del modelo.`;
                        warnings.push(w);
                        warn('applyOps', w);
                    }
                    if (origText.length > 100 && newText.length < origText.length * 0.15 && newText.length < 60) {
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
            // Multi-tier fallback: exact → whitespace → anchor → spacing-tolerant fuzzy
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
            // Tier 4: normalización agresiva sin whitespace — resuelve "septiembre17" vs "septiembre 17"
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
            // Tier 5: normalizar espaciado del LLM (agrega espacios faltantes entre letras/dígitos,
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
                    const w = `Op replace_text[${targetIdx}]: la referencia perderá una URL o DOI verificable; se aplica según la decisión del modelo.`;
                    warnings.push(w);
                    warn('applyOps', w);
                }
                if (origTextReplace.length > 100 && newTextReplace.length < origTextReplace.length * 0.15 && newTextReplace.length < 60) {
                    const w = `Op replace_text[${targetIdx}]: rechazada por riesgo de pérdida de contenido (original ${origTextReplace.length} chars → nuevo ${newTextReplace.length} chars).`;
                    warnings.push(w);
                    warn('applyOps', w);
                // Guard: evitar reemplazo masivo (search corto → newText enorme) — abuso de edit_document para añadir secciones
                } else if (searchLen < 200 && newTextReplace.length > 800 && newTextReplace.length > searchLen * 5) {
                    const w = `Op replace_text[${targetIdx}]: rechazada por expansión masiva (search ${searchLen} chars → newText ${newTextReplace.length} chars). Para añadir secciones nuevas usa el editor principal con op "insert", no edit_document.`;
                    warnings.push(w);
                    warn('applyOps', w);
                // Guard: edit_document está diseñado para correcciones acotadas. Si el bloque destino
                // no es una referencia semántica y el texto nuevo es grande, verificar que sea una edición legítima
                // (búsqueda sustancial + cambio proporcionado) y no una inserción masiva disfrazada.
                } else if (origTypeReplace && !isReferenceSemanticBlock(original) && newTextReplace.length > 500) {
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
                        const w = `Op replace_text[${targetIdx}]: bloque destino es tipo "${origTypeReplace}" (sin rol de referencia) con cambio desproporcionado (search ${searchLen} chars, ratio ${sizeRatio.toFixed(2)}x). Para modificaciones grandes en este tipo de bloque usa "modify" o "insert".`;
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

                // Compatibilidad de tipos flexible para encabezados (incluye 'Header' como sinónimo frecuente de la IA)
                const isHeading = (t: string) => t && (t.startsWith('Heading') || t.startsWith('Header') || t === 'Title' || t === 'Subtitle');
                const typesMatch = expectedType === blk?.type || (isHeading(expectedType || '') && isHeading(blk?.type || ''));

                if (expectedType && !typesMatch) continue;
                const patched = applyPatch(blk) as typeof blk;
                if (JSON.stringify(patched) !== JSON.stringify(blk)) {
                    if (wouldRemoveReferenceLocator(blk, patched)) {
                        const w = `Op patch_text_all[${i}]: la referencia perderá una URL o DOI verificable; se aplica según la decisión del modelo.`;
                        warnings.push(w);
                        warn('applyOps', w);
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
                // Tier 4: normalización agresiva sin whitespace — resuelve "septiembre17" vs "septiembre 17"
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
                // Tier 5: normalizar espaciado del LLM (agrega espacios faltantes entre letras/dígitos,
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

                        // Fallback final: normalización agresiva — eliminar TODOS los whitespace y comparar.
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
                        const w = `Op patch_text[${ptIdx}]: la referencia perderá una URL o DOI verificable; se aplica según la decisión del modelo.`;
                        warnings.push(w);
                        warn('applyOps', w);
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
            // Evidence checks stay advisory: a model can intentionally preserve a
            // print-only source or a repeated entry. The operation itself decides
            // placement and is never silently relocated by the runtime.
            if (isReferenceSemanticBlock(op.block) && !referenceBlockHasLocator(op.block)) {
                warnings.push('Op insert: la fuente no tiene URL o DOI verificable; se conserva según la decisión del modelo.');
            }
            if (isReferenceSemanticBlock(op.block) && isDuplicateReferenceInsert(result, op.block)) {
                warnings.push('Op insert: posible referencia duplicada; se conserva según la decisión del modelo.');
            }
            const after = typeof op.after === 'number' ? op.after : result.length - 1;
            const insertAt = Math.min(Math.max(after + 1, 0), result.length);
            result.splice(Math.max(insertAt, 0), 0, op.block);
            appliedCount++;
            record(op, 'applied', `Bloque insertado en índice ${Math.max(insertAt, 0)}.`, [Math.max(insertAt, 0)]);
        } else if (op.op === 'move' && typeof op.from === 'number' && typeof op.to === 'number') {
            const originalFrom = typeof op.originalFrom === 'number' ? op.originalFrom : op.from;
            const originalBlock = originalBlocks[originalFrom];
            const currentSourceIndex = originalBlock ? result.indexOf(originalBlock) : -1;
            const sourceIndex = currentSourceIndex >= 0 ? currentSourceIndex : op.from;
            if (sourceIndex >= 0 && sourceIndex < result.length) {
                const [block] = result.splice(sourceIndex, 1);
                let insertIdx = Math.min(Math.max(op.to, 0), result.length);
                result.splice(insertIdx, 0, block);
                appliedCount++;
                record(op, 'applied', `Bloque movido de ${sourceIndex} a ${insertIdx}.`, [sourceIndex, insertIdx]);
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

