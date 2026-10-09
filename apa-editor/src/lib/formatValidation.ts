import { AUTHOR_CONJUNCTION_WORD_RE, isNoDateValue, NO_DATE_PATTERN } from './citationLocale';
import {
    normalizeApaPaperType,
    normalizeCitationStyle,
    type ApaPaperType,
    type CitationStyle,
} from './citationStyle';
import { isSrsFormat, normalizeDocumentFormat } from './documentFormat';
import { auditIeeeReferenceConsistency } from './ieeeReferences';
import { resolveCitationPresentation, resolveDocumentPresentation } from './modelPresentation';
import { isReferenceSemanticBlock, isSemanticBlockType } from './semanticBlockType';
import { validateSrs } from './srsValidation';
import { validateDocumentModel } from './documentModelValidation';
import { describeCitationItemProblem, readDeclaredCitation } from './citationContract';

export type FormatIssue = {
    code: string;
    severity: 'warning' | 'error';
    blockId?: string;
    message: string;
    fixable: boolean;
};

export type FormatComplianceStatus = 'compliant' | 'with-warnings' | 'invalid';

export type FormatValidationResult = {
    issues: FormatIssue[];
    status: FormatComplianceStatus;
};

function normalizeApaHeadingText(value: unknown): string {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

const APA_STRUCTURAL_BLOCK_TYPES = new Set([
    'TitlePage',
    'AuthorNote',
    'Abstract',
    'Keywords',
    'Header',
    'HeaderImage',
    'PageBreak',
    'Title',
]);

function declaredBlockRole(block: any): string {
    const metadata = block?.metadata ?? {};
    const role = [metadata.semanticRole, metadata.role].find(value => typeof value === 'string');
    return typeof role === 'string' ? role.trim().toLowerCase() : '';
}

function documentTitleKey(blocks: any[]): string {
    const titlePage = blocks.find(block => block?.type === 'TitlePage');
    const title = titlePage?.metadata?.title ?? blocks.find(block => block?.type === 'Title')?.text;
    return normalizeApaHeadingText(title);
}

/**
 * APA 7 no etiqueta la introducción con un encabezado: el cuerpo empieza bajo
 * el título del trabajo. No se compara el texto con «Introducción» en un
 * idioma concreto: se avisa cuando el modelo declaró metadata.role
 * "introduction", o cuando el primer Heading1 del cuerpo (sin contenido antes)
 * no repite el título del trabajo; el mensaje cita el encabezado y el modelo
 * decide si es la etiqueta de introducción. Un encabezado más adelante o con
 * otro rol declarado no se marca.
 */
export function isRedundantApaIntroductionHeading(block: any, index: number, blocks: any[]): boolean {
    if (block?.type !== 'Heading1' || !normalizeApaHeadingText(block.text)) return false;
    const role = declaredBlockRole(block);
    if (role === 'introduction') return true;
    if (role) return false;

    const previousBodyContent = blocks.slice(0, index).some(previous => {
        if (!previous) return false;
        if (APA_STRUCTURAL_BLOCK_TYPES.has(previous.type)) return false;
        if (previous.type === 'Paragraph' && !String(previous.text ?? '').trim()) return false;
        return true;
    });
    if (previousBodyContent) return false;

    // Repeating the paper title at the top of the text is what APA asks for.
    const titleKey = documentTitleKey(blocks);
    return !titleKey || normalizeApaHeadingText(block.text) !== titleKey;
}

export function isApaLayoutSuppressed(block: any): boolean {
    // A compliance warning must never hide a block that the model or the user
    // deliberately kept. This legacy marker is therefore presentation-neutral.
    void block;
    return false;
}

/**
 * Compatibility hook for callers that previously normalized APA layout.
 * Formatting validation is advisory: it must not mark, hide, delete, or
 * reorder a semantic block selected by the model or user.
 */
export function normalizeApaLayoutBlocks(blocks: any[], citationStyle: CitationStyle = 'apa7'): any[] {
    void citationStyle;
    return blocks;
}

export const SUPPORTED_DOCUMENT_BLOCK_TYPES = new Set([
    'TitlePage', 'AuthorNote', 'Abstract', 'Keywords', 'Title',
    'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6',
    'Heading', 'SectionHeader', 'Subheading', 'Paragraph', 'BlockQuote',
    'Reference', 'ReferenceHeading', 'ListItem', 'Table', 'TableCaption', 'Figure', 'FigureCaption',
    'Equation', 'Footnote', 'Endnote', 'Appendix', 'Note', 'Header',
    'Caption', 'TableOfContents', 'TableOfFigures', 'TableOfTables',
    'HeaderImage', 'PageBreak', 'chart-request',
]);
const REFERENCE_YEAR_RE = new RegExp(`\\((?:${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)\\)`, 'i');
const APA_CITATION_RE = new RegExp(`\\(([^()]{1,180}?,\\s*(?:\\d{4}\\s*[a-z]?|${NO_DATE_PATTERN})(?:\\s*,[^()]*)?)\\)`, 'gi');
const IEEE_AUTHOR_DATE_RE = /\((\p{Lu}[^()\n]{1,100}?,\s*\d{4}\s*[a-z]?)\)/gu;
const BRACKETED_TEXT_RE = /\[([^\]\r\n]{1,1000})\](?!\()/gu;

function containsTemplateMarker(text: string): boolean {
    BRACKETED_TEXT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BRACKETED_TEXT_RE.exec(text)) !== null) {
        const candidate = match[1].replace(/\s+/g, ' ').trim();
        if (!candidate || /^\d+(?:\s*[-–—,;]\s*\d+)*$/.test(candidate)) continue;
        if (/^https?:\/\//i.test(candidate)) continue;

        const wordCount = (candidate.match(/\p{L}[\p{L}\p{M}'’\-]*/gu) ?? []).length;
        const hasInstructionalShape = candidate.length >= 32 || /[.!?:;]/u.test(candidate);
        if (wordCount >= 4 && hasInstructionalShape) return true;
    }
    return false;
}

function normalizeKey(value: unknown): string {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\bet\s+al\.?/gi, ' ')
        .replace(AUTHOR_CONJUNCTION_WORD_RE, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function getReferenceAuthor(block: any): string {
    const metadata = block?.metadata ?? {};
    if (typeof metadata.author === 'string' && metadata.author.trim()) return metadata.author.trim();
    if (Array.isArray(metadata.authors) && metadata.authors.length > 0) {
        return metadata.authors.map((author: any) => author?.corporate || author?.last || '').filter(Boolean).join(' & ');
    }
    const text = typeof block?.text === 'string' ? block.text.replace(/^\s*\[\d+\]\s*/, '') : '';
    const yearIndex = text.search(REFERENCE_YEAR_RE);
    return yearIndex > 0 ? text.slice(0, yearIndex).replace(/[.,;:]$/, '').trim() : '';
}

function getReferenceYear(block: any): string {
    const metadataYear = String(block?.metadata?.year ?? '').trim();
    if (metadataYear) return metadataYear;
    const text = typeof block?.text === 'string' ? block.text : '';
    return text.match(REFERENCE_YEAR_RE)?.[0]?.replace(/[()]/g, '').trim() ?? '';
}

function getReferenceTitle(block: any): string {
    return String(block?.metadata?.title ?? block?.text ?? '').trim();
}

function hasMetadataValue(metadata: Record<string, unknown>, ...keys: string[]): boolean {
    return keys.some(key => {
        const value = metadata[key];
        if (Array.isArray(value)) return value.some(item => String(item ?? '').trim().length > 0);
        return String(value ?? '').trim().length > 0;
    });
}

function collectPresentationText(value: unknown, texts: string[], seen: Set<unknown>, depth = 0): void {
    if (typeof value === 'string') {
        if (value.length > 0) texts.push(value);
        return;
    }
    if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
        value.forEach(item => collectPresentationText(item, texts, seen, depth + 1));
        return;
    }
    Object.values(value).forEach(item => collectPresentationText(item, texts, seen, depth + 1));
}

/**
 * `presentation.citations` points at literals that live in the visible text;
 * it is not rendered content. Searching it would find every declared literal
 * once more in its own pointer, so a literal missing from the visible text
 * could never be reported and a single occurrence would look repeated.
 */
function visiblePresentation(presentation: unknown): unknown {
    if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)) return presentation;
    const { citations: _declaredCitations, ...rendered } = presentation as Record<string, unknown>;
    return rendered;
}

/**
 * Validation searches the same model-authored presentation JSON that Canvas
 * and DOCX render. This makes a citation inside a literal caption, note or
 * custom label visible to the format audit without assigning it a language.
 */
export function getBlockSearchTexts(block: any): string[] {
    if (!block || typeof block !== 'object') return [];
    const values: unknown[] = [block.text];
    const metadata = block.metadata;
    if (metadata && typeof metadata === 'object') {
        values.push(
            metadata.note,
            metadata.caption,
            metadata.title,
            metadata.description,
            metadata.altText,
            metadata.formattedText,
            visiblePresentation(metadata.presentation),
        );
    }
    const texts: string[] = [];
    const seen = new Set<unknown>();
    values.forEach(value => collectPresentationText(value, texts, seen));
    return Array.from(new Set(texts));
}

function replaceReferenceYear(text: string, oldYear: string, newYear: string): string {
    if (!oldYear || oldYear === newYear) return text;
    const escaped = oldYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp(`\\(${escaped}\\)`, 'i'), `(${newYear})`);
}

/**
 * Applies APA same-author/same-year suffixes to reference metadata and visible
 * reference text. In-text citations that are already suffixed are preserved;
 * ambiguous unsuffixed citations are reported by validateFormatting.
 */
export function applyApaReferenceYearSuffixes(blocks: any[]): any[] {
    if (!Array.isArray(blocks)) return blocks;
    const numbering = resolveDocumentPresentation(blocks).numbering;
    if (numbering.referenceYearSuffix !== 'auto' && numbering.referenceSuffix !== 'auto') {
        return blocks;
    }
    const references = blocks.filter(isReferenceSemanticBlock);
    const groups = new Map<string, any[]>();

    for (const block of references) {
        const year = getReferenceYear(block);
        const baseYear = year.replace(/[a-z]$/i, '').trim();
        const author = normalizeKey(getReferenceAuthor(block));
        if (!author || !baseYear || !(/^\d{4}$/.test(baseYear) || isNoDateValue(baseYear))) continue;
        const key = `${author}|${baseYear.toLowerCase()}`;
        const group = groups.get(key) ?? [];
        group.push(block);
        groups.set(key, group);
    }

    const suffixByBlock = new Map<any, string>();
    for (const group of groups.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => getReferenceTitle(a).localeCompare(getReferenceTitle(b), undefined, { sensitivity: 'base' }));
        group.forEach((block, index) => {
            const oldYear = getReferenceYear(block);
            const baseYear = oldYear.replace(/[a-z]$/i, '').trim();
            const suffix = isNoDateValue(baseYear)
                ? `${baseYear}-${String.fromCharCode(97 + index)}`
                : `${baseYear}${String.fromCharCode(97 + index)}`;
            suffixByBlock.set(block, suffix);
        });
    }

    if (suffixByBlock.size === 0) return blocks;

    return blocks.map(block => {
        const newYear = suffixByBlock.get(block);
        if (!newYear) return block;
        const oldYear = getReferenceYear(block);
        return {
            ...block,
            text: replaceReferenceYear(typeof block.text === 'string' ? block.text : '', oldYear, newYear),
            metadata: {
                ...(block.metadata ?? {}),
                year: newYear,
                apaYearSuffix: newYear.slice(-1),
            },
        };
    });
}

const CITATION_YEAR_PREFIX_RE = new RegExp(`^[\\s\\S]*?(?:\\d{4}\\s*[a-z]?|${NO_DATE_PATTERN})`, 'i');

/**
 * A locator after the year, in any language: an abbreviation or word followed
 * by a number ("p. 12", "párr. 3", "S. 12", "chap. 2", "line 4", "§ 5") or an
 * abbreviation with a name ("sec. Método"). No list of locator words.
 */
function hasLocator(citation: string): boolean {
    const afterYear = citation.replace(CITATION_YEAR_PREFIX_RE, '');
    return /,\s*(?:[\p{L}§¶]{1,12}\.?\s*\d|\p{L}{1,10}\.\s*\S)/u.test(afterYear);
}

/** A quotation in straight, curly, guillemet, low-9 or CJK quotation marks. */
const QUOTATION_RE = /["“”«»„‚‘’「『][^"“”«»„‚‘’「」『』]+["“”«»‘’」』]/u;

function validateApa(blocks: any[], paperType: ApaPaperType, issues: FormatIssue[]): void {
    const titlePage = blocks.find(block => block?.type === 'TitlePage');
    if (!titlePage) {
        issues.push({ code: 'APA_TITLE_PAGE_MISSING', severity: 'warning', message: 'El documento APA no contiene un bloque TitlePage.', fixable: true });
    }
    if (titlePage) {
        const metadata = (titlePage.metadata ?? {}) as Record<string, unknown>;
        const blockId = String(titlePage.id ?? '');
        const requiredFields = paperType === 'professional'
            ? [
                [['title'], 'APA_TITLE_MISSING', 'título'],
                [['author', 'authors'], 'APA_AUTHOR_MISSING', 'autor(es)'],
                [['institution', 'affiliation', 'university', 'organization'], 'APA_AFFILIATION_MISSING', 'afiliación institucional'],
            ] as const
            : [
                [['title'], 'APA_TITLE_MISSING', 'título'],
                [['author', 'authors'], 'APA_AUTHOR_MISSING', 'autor(es)'],
                [['institution', 'affiliation', 'university', 'organization'], 'APA_AFFILIATION_MISSING', 'afiliación institucional'],
                [['course', 'subject', 'class'], 'APA_COURSE_MISSING', 'curso/asignatura'],
                [['instructor', 'teacher', 'professor', 'tutor'], 'APA_INSTRUCTOR_MISSING', 'docente'],
                [['date', 'fecha'], 'APA_DATE_MISSING', 'fecha de entrega'],
            ] as const;
        for (const [keys, code, label] of requiredFields) {
            if (!hasMetadataValue(metadata, ...keys)) {
                issues.push({ code, severity: 'warning', blockId, message: `La portada APA no contiene ${label}.`, fixable: true });
            }
        }
        if (paperType === 'professional' && !hasMetadataValue(metadata, 'runningHead')) {
            issues.push({ code: 'APA_RUNNING_HEAD_MISSING', severity: 'warning', blockId, message: 'El modo profesional requiere un running head en la portada.', fixable: true });
        }
    }

    validateApaBlocks(blocks, issues, { structure: true });
    validateApaSameAuthorYear(blocks, issues);
}

/**
 * Citation and reference rules of APA 7. They apply wherever the document
 * cites with APA, including an SRS (`structure: false` skips the rules that
 * belong to the APA paper layout: the introduction heading and the generic
 * template-marker check, which the SRS validator replaces).
 */
function validateApaBlocks(blocks: any[], issues: FormatIssue[], options: { structure: boolean }): void {
    for (const [index, block] of blocks.entries()) {
        const blockId = String(block?.id ?? index);
        let blockHasPlaceholder = false;
        if (options.structure && isRedundantApaIntroductionHeading(block, index, blocks) && !isApaLayoutSuppressed(block)) {
            issues.push({
                code: 'APA_INTRODUCTION_HEADING_REDUNDANT',
                severity: 'warning',
                blockId,
                message: `El primer encabezado del cuerpo es «${String(block.text ?? '').trim().slice(0, 80)}». En APA 7 la introducción no lleva encabezado: el texto comienza bajo el título del trabajo. Si este encabezado es la etiqueta de introducción (en cualquier idioma), elimínalo o sustitúyelo por el título; si es otra sección, ignora este aviso.`,
                fixable: true,
            });
        }
        if (isReferenceSemanticBlock(block)) {
            const author = getReferenceAuthor(block);
            const title = getReferenceTitle(block);
            if (!author || !title) {
                issues.push({ code: 'APA_REFERENCE_METADATA_INCOMPLETE', severity: 'warning', blockId, message: 'La referencia no tiene autor o título identificable; se conserva el texto original.', fixable: false });
            }
        }
        for (const text of getBlockSearchTexts(block)) {
            if (options.structure && !blockHasPlaceholder && !isReferenceSemanticBlock(block) && containsTemplateMarker(text)) {
                issues.push({
                    code: 'APA_PLACEHOLDER_CONTENT',
                    severity: 'warning',
                    blockId,
                    message: 'El bloque conserva un marcador de plantilla. Completa el contenido antes de declarar el documento conforme a APA 7.',
                    fixable: false,
                });
                blockHasPlaceholder = true;
            }
            for (const match of text.matchAll(APA_CITATION_RE)) {
                const citation = match[1] ?? '';
                if (QUOTATION_RE.test(text.slice(Math.max(0, (match.index ?? 0) - 160), match.index ?? 0)) && !hasLocator(citation)) {
                    issues.push({ code: 'APA_QUOTE_LOCATOR_MISSING', severity: 'warning', blockId, message: 'Una cita textual parece no incluir página, párrafo u otro localizador.', fixable: true });
                }
            }
        }
    }
}

function validateApaSameAuthorYear(blocks: any[], issues: FormatIssue[]): void {
    for (const [key, group] of collectSameAuthorYearGroups(blocks)) {
        const hasPlainCitation = blocks.some(block => getBlockSearchTexts(block).some(text => {
            const author = key.split('|')[0];
            return text.toLowerCase().includes(author) && new RegExp(`\\b${group.baseYear}\\b`, 'i').test(text) && !new RegExp(`\\b${group.baseYear}[a-z]\\b`, 'i').test(text);
        }));
        if (hasPlainCitation) {
            issues.push({ code: 'APA_SAME_AUTHOR_YEAR_AMBIGUOUS', severity: 'warning', message: `Hay varias referencias del mismo autor y año (${group.baseYear}); las citas deben usar sufijos a/b/c.`, fixable: true });
        }
    }
}

/** SRS structure and requirement quality, plus APA 7 citations and references. */
function validateSrsDocument(blocks: any[], issues: FormatIssue[]): void {
    issues.push(...validateSrs(blocks));
    validateApaBlocks(blocks, issues, { structure: false });
    validateApaSameAuthorYear(blocks, issues);
}

function collectSameAuthorYearGroups(blocks: any[]): Map<string, { baseYear: string; count: number }> {
    const groups = new Map<string, { baseYear: string; count: number }>();
    for (const block of blocks.filter(isReferenceSemanticBlock)) {
        const author = normalizeKey(getReferenceAuthor(block));
        const baseYear = getReferenceYear(block).replace(/[a-z]$/i, '').trim();
        if (!author || !baseYear) continue;
        const key = `${author}|${baseYear}`;
        const current = groups.get(key) ?? { baseYear, count: 0 };
        current.count += 1;
        groups.set(key, current);
    }
    return new Map([...groups].filter(([, group]) => group.count > 1));
}

function validateIeee(blocks: any[], issues: FormatIssue[]): void {
    const audit = auditIeeeReferenceConsistency(blocks);
    const declaredSourceIds = new Set(
        blocks
            .filter(isReferenceSemanticBlock)
            .map(block => typeof block?.metadata?.sourceId === 'string' ? block.metadata.sourceId.trim() : '')
            .filter(Boolean),
    );
    const citedSourceIds = new Set(
        blocks.flatMap(block => resolveCitationPresentation(block).citations.flatMap(citation => citation.sourceIds)),
    );
    const hasExplicitSourceContract = declaredSourceIds.size > 0 || citedSourceIds.size > 0;

    if (hasExplicitSourceContract) {
        const missingSourceIds = [...citedSourceIds].filter(sourceId => !declaredSourceIds.has(sourceId));
        if (missingSourceIds.length > 0) {
            issues.push({
                code: 'IEEE_CITATION_SOURCE_MISSING',
                severity: 'warning',
                message: `Hay citas declaradas que no enlazan una referencia sourceId: ${missingSourceIds.join(', ')}.`,
                fixable: false,
            });
        }
    }

    if (!hasExplicitSourceContract && audit.missingReferences.length > 0) {
        issues.push({ code: 'IEEE_MISSING_REFERENCE', severity: 'warning', message: `Faltan referencias para las citas [${audit.missingReferences.join(', ')}].`, fixable: false });
    }
    if (!hasExplicitSourceContract && audit.uncitedReferences.length > 0) {
        issues.push({ code: 'IEEE_UNCITED_REFERENCE', severity: 'warning', message: `Hay referencias no citadas: [${audit.uncitedReferences.join(', ')}].`, fixable: false });
    }
    if (!hasExplicitSourceContract && audit.duplicateReferenceNumbers.length > 0) {
        issues.push({ code: 'IEEE_DUPLICATE_REFERENCE_NUMBER', severity: 'error', message: `Hay números IEEE duplicados: [${audit.duplicateReferenceNumbers.join(', ')}].`, fixable: true });
    }
    for (const [index, block] of blocks.entries()) {
        const blockId = String(block?.id ?? index);
        const citationPresentation = resolveCitationPresentation(block);
        for (const text of getBlockSearchTexts(block)) {
            // "[1]–[3]" is IEEE; a range or list inside one pair of brackets ("[1-3]", "[1, 2]") is not.
            if (!citationPresentation.declared && /\[\s*\d+\s*(?:[-–—]|,)\s*\d+/.test(text)) {
                issues.push({ code: 'IEEE_RANGE_NOT_EXPANDED', severity: 'warning', blockId, message: 'La cita IEEE agrupa varios números en unos mismos corchetes; usa un corchete por número ([1], [3]) y, para tres o más consecutivos, un rango con raya ([1]–[3]).', fixable: true });
            }
            if (!citationPresentation.declared && IEEE_AUTHOR_DATE_RE.test(text)) {
                IEEE_AUTHOR_DATE_RE.lastIndex = 0;
                issues.push({ code: 'IEEE_AUTHOR_DATE_CITATION', severity: 'warning', blockId, message: 'El documento IEEE contiene una cita autor-fecha; solo se convierte si existe una coincidencia inequívoca.', fixable: true });
            }
        }
        const sourceId = typeof block?.metadata?.sourceId === 'string' ? block.metadata.sourceId.trim() : '';
        if (isReferenceSemanticBlock(block) && !sourceId && !/^\s*\[\d+\]\s+/.test(String(block.text ?? ''))) {
            issues.push({ code: 'IEEE_REFERENCE_NUMBER_MISSING', severity: 'warning', blockId, message: 'La referencia IEEE no empieza con un número entre corchetes.', fixable: true });
        }
    }
}

function validateExplicitCitationContracts(blocks: any[], issues: FormatIssue[]): void {
    const sourceIdCounts = new Map<string, number>();
    for (const block of blocks.filter(isReferenceSemanticBlock)) {
        const sourceId = typeof block?.metadata?.sourceId === 'string' ? block.metadata.sourceId.trim() : '';
        if (sourceId) sourceIdCounts.set(sourceId, (sourceIdCounts.get(sourceId) ?? 0) + 1);
    }
    for (const [sourceId, count] of sourceIdCounts) {
        if (count > 1) {
            issues.push({
                code: 'CITATION_SOURCE_ID_DUPLICATE',
                severity: 'error',
                message: `El sourceId "${sourceId}" está declarado en ${count} referencias; una cita nativa no puede resolverse de forma inequívoca.`,
                fixable: false,
            });
        }
    }

    for (const [index, block] of blocks.entries()) {
        const presentation = block?.metadata?.presentation;
        if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)
            || !Object.prototype.hasOwnProperty.call(presentation, 'citations')) continue;
        const rawCitations = (presentation as Record<string, unknown>).citations;
        const blockId = String(block?.id ?? index);
        if (!Array.isArray(rawCitations)) {
            issues.push({ code: 'CITATION_CONTRACT_INVALID', severity: 'error', blockId, message: 'metadata.presentation.citations debe ser un arreglo.', fixable: false });
            continue;
        }
        const searchableTexts = getBlockSearchTexts(block);
        rawCitations.forEach((rawCitation, citationIndex) => {
            const problem = describeCitationItemProblem(rawCitation, citationIndex);
            const declared = readDeclaredCitation(rawCitation);
            if (problem || !declared) {
                issues.push({ code: 'CITATION_CONTRACT_INVALID', severity: 'error', blockId, message: problem ?? `La cita declarada ${citationIndex + 1} es inválida.`, fixable: false });
                return;
            }
            const citation = rawCitation as Record<string, unknown>;
            const literal = declared.text;
            for (const sourceId of declared.sourceIds) {
                if ((sourceIdCounts.get(sourceId) ?? 0) !== 1) {
                    issues.push({ code: 'CITATION_SOURCE_MISSING', severity: 'error', blockId, message: `La cita "${literal}" no enlaza exactamente una referencia con sourceId "${sourceId}".`, fixable: false });
                }
            }

            const start = citation.start;
            if (start !== undefined) {
                const text = typeof block?.text === 'string' ? block.text : '';
                if (!Number.isSafeInteger(start) || Number(start) < 0 || text.slice(Number(start), Number(start) + literal.length) !== literal) {
                    issues.push({ code: 'CITATION_SPAN_INVALID', severity: 'error', blockId, message: `El start de la cita "${literal}" no coincide con el texto literal del bloque.`, fixable: false });
                }
                return;
            }
            const occurrences = searchableTexts.reduce((count, text) => {
                let cursor = 0;
                let total = count;
                while (literal && (cursor = text.indexOf(literal, cursor)) !== -1) {
                    total += 1;
                    cursor += literal.length;
                }
                return total;
            }, 0);
            if (occurrences === 0) {
                issues.push({ code: 'CITATION_LITERAL_MISSING', severity: 'error', blockId, message: `La cita declarada "${literal}" no aparece en el contenido visible del bloque.`, fixable: false });
            } else if (occurrences > 1) {
                issues.push({ code: 'CITATION_SPAN_AMBIGUOUS', severity: 'warning', blockId, message: `La cita "${literal}" aparece varias veces; declara start para seleccionar la ocurrencia exacta.`, fixable: true });
            }
        });
    }
}

export function validateFormatting(
    blocks: any[],
    options: { citationStyle?: CitationStyle; documentFormat?: unknown; apaPaperType?: ApaPaperType } = {},
): FormatValidationResult {
    const documentFormat = normalizeDocumentFormat(options.documentFormat, options.citationStyle);
    const citationStyle = isSrsFormat(documentFormat) ? 'apa7' : normalizeCitationStyle(options.citationStyle);
    const declaredPaperType = (Array.isArray(blocks) ? blocks : [])
        .find(block => block?.type === 'TitlePage')?.metadata?.paperType;
    const paperType = declaredPaperType === 'student' || declaredPaperType === 'professional'
        ? declaredPaperType
        : normalizeApaPaperType(options.apaPaperType);
    const issues: FormatIssue[] = [];

    for (const [index, block] of (Array.isArray(blocks) ? blocks : []).entries()) {
        const type = typeof block?.type === 'string' ? block.type.trim() : '';
        if (!isSemanticBlockType(type)) {
            issues.push({ code: 'UNSUPPORTED_BLOCK_TYPE', severity: 'error', blockId: String(block?.id ?? index), message: `El bloque ${String(block?.type ?? 'sin tipo')} no cumple el contrato seguro de tipo.`, fixable: false });
        } else if (!SUPPORTED_DOCUMENT_BLOCK_TYPES.has(type)) {
            issues.push({ code: 'CUSTOM_BLOCK_TYPE', severity: 'warning', blockId: String(block?.id ?? index), message: `El bloque semántico ${type} se preservará y se renderizará de forma genérica.`, fixable: false });
        }
    }

    validateExplicitCitationContracts(Array.isArray(blocks) ? blocks : [], issues);
    validateDocumentModel(Array.isArray(blocks) ? blocks : [], issues);

    const safeBlocks = Array.isArray(blocks) ? blocks : [];
    if (isSrsFormat(documentFormat)) validateSrsDocument(safeBlocks, issues);
    else if (citationStyle === 'ieee') validateIeee(blocks, issues);
    else validateApa(blocks, paperType, issues);

    const status: FormatComplianceStatus = issues.some(issue => issue.severity === 'error')
        ? 'invalid'
        : issues.length > 0
            ? 'with-warnings'
            : 'compliant';
    return { issues, status };
}
