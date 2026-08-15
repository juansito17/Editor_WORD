import {
    normalizeApaPaperType,
    normalizeCitationStyle,
    type ApaPaperType,
    type CitationStyle,
} from './citationStyle';
import { auditIeeeReferenceConsistency } from './ieeeReferences';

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

export const SUPPORTED_DOCUMENT_BLOCK_TYPES = new Set([
    'TitlePage', 'AuthorNote', 'Abstract', 'Keywords', 'Title',
    'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6',
    'Heading', 'SectionHeader', 'Subheading', 'Paragraph', 'BlockQuote',
    'Reference', 'ListItem', 'Table', 'TableCaption', 'Figure', 'FigureCaption',
    'Equation', 'Footnote', 'Endnote', 'Appendix', 'Note', 'Header',
    'Caption', 'TableOfContents', 'TableOfFigures', 'TableOfTables',
    'HeaderImage', 'chart-request',
]);

const REFERENCE_YEAR_RE = /\((?:s\.?\s*f\.?|n\.?\s*d\.?|\d{4}[a-z]?)\)/i;
const APA_CITATION_RE = /\(([^()]{1,180}?,\s*(?:\d{4}[a-z]?|s\.?\s*f\.?|n\.?\s*d\.?)(?:\s*,[^()]*)?)\)/gi;
const IEEE_AUTHOR_DATE_RE = /\(([A-ZÁÉÍÓÚÜÑ][^()\n]{1,100}?,\s*\d{4}[a-z]?)\)/g;

function normalizeKey(value: unknown): string {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(?:et\s+al\.?|and|y|e)\b/gi, ' ')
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

export function getBlockSearchTexts(block: any): string[] {
    if (!block || typeof block !== 'object') return [];
    const values: unknown[] = [block.text];
    const metadata = block.metadata;
    if (metadata && typeof metadata === 'object') {
        values.push(metadata.note, metadata.caption, metadata.title, metadata.description, metadata.altText);
    }
    return values.filter((value): value is string => typeof value === 'string' && value.length > 0);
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
    const references = blocks.filter(block => block?.type === 'Reference');
    const groups = new Map<string, any[]>();

    for (const block of references) {
        const year = getReferenceYear(block);
        const baseYear = year.replace(/[a-z]$/i, '').trim();
        const author = normalizeKey(getReferenceAuthor(block));
        if (!author || !baseYear || !/^(?:\d{4}|s\.?\s*f\.?|n\.?\s*d\.?)$/i.test(baseYear)) continue;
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
            const suffix = /^(?:s\.?\s*f\.?|n\.?\s*d\.?)$/i.test(baseYear)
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

function hasLocator(value: string): boolean {
    return /\b(?:p{1,2}\.\s*\d+|para\.\s*\d+|chapter\s+\d+|sec(?:tion)?\.\s*[^,;)]+|lines?\s+\d+)/i.test(value);
}

function validateApa(blocks: any[], paperType: ApaPaperType, issues: FormatIssue[]): void {
    const titlePage = blocks.find(block => block?.type === 'TitlePage');
    if (!titlePage) {
        issues.push({ code: 'APA_TITLE_PAGE_MISSING', severity: 'warning', message: 'El documento APA no contiene un bloque TitlePage.', fixable: true });
    }
    if (paperType === 'professional' && titlePage && !String(titlePage.metadata?.runningHead ?? '').trim()) {
        issues.push({ code: 'APA_RUNNING_HEAD_MISSING', severity: 'warning', blockId: String(titlePage.id ?? ''), message: 'El modo profesional requiere un running head en la portada.', fixable: true });
    }

    for (const [index, block] of blocks.entries()) {
        const blockId = String(block?.id ?? index);
        if (block?.type === 'Reference') {
            const author = getReferenceAuthor(block);
            const title = getReferenceTitle(block);
            if (!author || !title) {
                issues.push({ code: 'APA_REFERENCE_METADATA_INCOMPLETE', severity: 'warning', blockId, message: 'La referencia no tiene autor o título identificable; se conserva el texto original.', fixable: false });
            }
        }
        for (const text of getBlockSearchTexts(block)) {
            for (const match of text.matchAll(APA_CITATION_RE)) {
                const citation = match[1] ?? '';
                if (/["“][^"”]+["”]/.test(text.slice(Math.max(0, (match.index ?? 0) - 160), match.index ?? 0)) && !hasLocator(citation)) {
                    issues.push({ code: 'APA_QUOTE_LOCATOR_MISSING', severity: 'warning', blockId, message: 'Una cita textual parece no incluir página, párrafo u otro localizador.', fixable: true });
                }
            }
        }
    }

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

function collectSameAuthorYearGroups(blocks: any[]): Map<string, { baseYear: string; count: number }> {
    const groups = new Map<string, { baseYear: string; count: number }>();
    for (const block of blocks.filter(item => item?.type === 'Reference')) {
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
    if (audit.missingReferences.length > 0) {
        issues.push({ code: 'IEEE_MISSING_REFERENCE', severity: 'warning', message: `Faltan referencias para las citas [${audit.missingReferences.join(', ')}].`, fixable: false });
    }
    if (audit.uncitedReferences.length > 0) {
        issues.push({ code: 'IEEE_UNCITED_REFERENCE', severity: 'warning', message: `Hay referencias no citadas: [${audit.uncitedReferences.join(', ')}].`, fixable: false });
    }
    if (audit.duplicateReferenceNumbers.length > 0) {
        issues.push({ code: 'IEEE_DUPLICATE_REFERENCE_NUMBER', severity: 'error', message: `Hay números IEEE duplicados: [${audit.duplicateReferenceNumbers.join(', ')}].`, fixable: true });
    }
    for (const [index, block] of blocks.entries()) {
        const blockId = String(block?.id ?? index);
        for (const text of getBlockSearchTexts(block)) {
            if (/\[\s*\d+\s*\]\s*[-–—]\s*\[\s*\d+\s*\]/.test(text) || /\[\s*\d+\s*[-–—]\s*\d+/.test(text)) {
                issues.push({ code: 'IEEE_RANGE_NOT_EXPANDED', severity: 'warning', blockId, message: 'La cita IEEE usa un rango compacto; debe expandirse en números individuales.', fixable: true });
            }
            if (IEEE_AUTHOR_DATE_RE.test(text)) {
                IEEE_AUTHOR_DATE_RE.lastIndex = 0;
                issues.push({ code: 'IEEE_AUTHOR_DATE_CITATION', severity: 'warning', blockId, message: 'El documento IEEE contiene una cita autor-fecha; solo se convierte si existe una coincidencia inequívoca.', fixable: true });
            }
        }
        if (block?.type === 'Reference' && !/^\s*\[\d+\]\s+/.test(String(block.text ?? ''))) {
            issues.push({ code: 'IEEE_REFERENCE_NUMBER_MISSING', severity: 'warning', blockId, message: 'La referencia IEEE no empieza con un número entre corchetes.', fixable: true });
        }
    }
}

export function validateFormatting(
    blocks: any[],
    options: { citationStyle?: CitationStyle; apaPaperType?: ApaPaperType } = {},
): FormatValidationResult {
    const citationStyle = normalizeCitationStyle(options.citationStyle);
    const paperType = normalizeApaPaperType(options.apaPaperType);
    const issues: FormatIssue[] = [];

    for (const [index, block] of (Array.isArray(blocks) ? blocks : []).entries()) {
        if (!block?.type || !SUPPORTED_DOCUMENT_BLOCK_TYPES.has(block.type)) {
            issues.push({ code: 'UNSUPPORTED_BLOCK_TYPE', severity: 'error', blockId: String(block?.id ?? index), message: `El bloque ${String(block?.type ?? 'sin tipo')} no tiene un renderizador semántico soportado.`, fixable: false });
        }
    }

    if (citationStyle === 'ieee') validateIeee(blocks, issues);
    else validateApa(blocks, paperType, issues);

    const status: FormatComplianceStatus = issues.some(issue => issue.severity === 'error')
        ? 'invalid'
        : issues.length > 0
            ? 'with-warnings'
            : 'compliant';
    return { issues, status };
}
