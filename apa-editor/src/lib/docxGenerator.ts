import { Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak, Header, PageNumber, SimpleField, Table, TableRow, TableCell, BorderStyle, WidthType, HeightRule, ShadingType, TableLayoutType, ImageRun, HeadingLevel, VerticalAlign, TabStopType, CommentRangeStart, CommentRangeEnd, CommentReference, ExternalHyperlink, UnderlineType, Footer, LevelFormat } from 'docx';
import { parseInlineMarks } from '@/lib/inlineMarks';
import { LIST_BULLETS, MAX_LIST_LEVEL, isCustomListItem, resolveListMarkers, type ListMarker, type ListStyle } from '@/lib/listMarkers';
import { getHeaderRowCount, resolveTableLayout, type CellAlign } from '@/lib/tableModel';
import { DEFAULT_PAGE_MARGIN_TWIPS, LETTER_DOCX_PAGE_SIZE, resolvePageLayoutOverride, toDocxPageProperties } from '@/lib/pageLayout';
import { parsePipeTableRows } from './pipeTable';
import { getImageDimensions } from './imageDimensions';
import { getDocumentFormatProfile, isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from './documentFormat';
import { resolveDocxFormatProfile, type DocxFormatProfile } from './docxFormatProfile';
import {
    SRS_BULLETS_NUMBERING_REFERENCE,
    SRS_HEADINGS_NUMBERING_REFERENCE,
    SRS_TEXT_WIDTH_TWIPS,
    buildSrsHeadersFooters,
    buildSrsNumbering,
    buildSrsPageProperties,
    buildSrsStyles,
    buildSrsTitlePageParagraphs,
    buildSrsTocFieldXml,
} from './docxSrs';
import {
    computeSrsStructure,
    getSrsBodyIndentTwips,
    getSrsHeadingLayout,
    getSrsHeadingLevel,
    isSrsHeadingNumbered,
} from './srsNumbering';
import { SRS_PALETTE, SRS_SYMBOL_FONT_FAMILY, hasDeclaredCaption, resolveSrsTablePresentation, srsWordColor } from './srsStyle';
import sharp from 'sharp';
import { log } from './logger';
import { buildEquationXml, eqPlaceholderText, OMML_NAMESPACE } from './ommlGenerator';
import { normalizeApaPaperType, normalizeCitationStyle, type ApaPaperType, type CitationStyle } from './citationStyle';

import JSZip from 'jszip';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';
import { attachEmbeddedEditorState } from './docxEmbeddedState';
import { getSemanticMetadataEntries, humanizeSemanticLabel, isReferenceSemanticBlock } from './semanticBlockType';
import {
    resolveAppendixPresentation,
    resolveCaptionPresentation,
    resolveCitationPresentation,
    resolveDocumentPresentation,
    resolveImageAlternativeText,
    resolveInlineHeadingPresentation,
    resolveNavigationInstruction,
    resolveNavigationTitle,
    resolveNotePresentation,
    resolvePresentationLabel,
    resolvePresentationLocale,
    resolveReferencePresentationText,
    resolveWordCitationLcid,
    resolveWordDocumentLocale,
    type CitationPresentationResolution,
} from './modelPresentation';

export type AuthorEntry = { last?: string; first?: string; corporate?: string };

export type ReferenceMetadata = {
    type?: string;
    author?: string;                // string form (legacy / display)
    authors?: AuthorEntry[];        // structured form — preferred; eliminates splitAuthors() parsing
    authorRole?: string;            // Word bibliography author role override
    year?: string;
    title?: string;
    publisher?: string;
    city?: string;
    url?: string;
    journal?: string;
    volume?: string;
    issue?: string;
    pages?: string;
    doi?: string;
    editor?: string;                // BookSection: editor(s) string
    editorPlural?: boolean;         // BookSection: true → (Eds.), false/absent → (Ed.)
    bookTitle?: string;             // BookSection: title of the containing book
    edition?: string;               // Book: raw edition label e.g. "3rd" or "3.ª"
    editionFormatted?: string;      // Book: pre-formatted edition string e.g. "(3rd ed.)" — overrides edition
    siteName?: string;              // InternetSite: name of the website (e.g. "CDC", "OMS")
    medium?: string;
    conferenceName?: string;
    thesisType?: string;
    institution?: string;
    department?: string;
    countryRegion?: string;
    distributor?: string;
    productionCompany?: string;
    broadcaster?: string;
    albumTitle?: string;
    recordingNumber?: string;
    theater?: string;
    court?: string;
    caseNumber?: string;
    reporter?: string;
    patentNumber?: string;
    version?: string;
    numberVolumes?: string;
    formattedText?: string;         // exact reference text chosen by the model/user
    sourceId?: string;              // model-declared stable identity for native Word citations
    presentation?: Record<string, unknown>;
};

function pickDefinedReferenceFields(reference: ReferenceMetadata): ReferenceMetadata {
    return Object.fromEntries(
        Object.entries(reference).filter(([, value]) => value !== undefined && value !== null && value !== '')
    ) as ReferenceMetadata;
}

function resolveReferenceMetadata(block: any): ReferenceMetadata {
    const rawMetadata = block?.metadata && typeof block.metadata === 'object' && !Array.isArray(block.metadata)
        ? block.metadata as Record<string, unknown>
        : {};
    // `sourceType` is a semantic alias the model may use with a custom block
    // type. Preserve it as the explicit Word source type; do not infer one.
    const metadata: ReferenceMetadata = {
        ...rawMetadata,
        ...(typeof rawMetadata.sourceType === 'string'
            ? { type: rawMetadata.sourceType }
            : {}),
    } as ReferenceMetadata;
    const text = typeof block?.text === 'string' ? block.text.trim() : '';

    // Structured metadata is authoritative.  Re-parsing a localized literal
    // can turn the entire reference into an English-shaped title or overwrite
    // an explicit author/year.  Plain-text parsing remains only as a legacy
    // fallback for references that contain no metadata at all.
    if (Object.keys(rawMetadata).length > 0 || !text) {
        return metadata;
    }

    const parsed = parseReferenceText(text);
    const parsedFields = pickDefinedReferenceFields(parsed);

    return {
        ...parsedFields,
        authors: parsedFields.author ? splitAuthors(parsedFields.author) : undefined,
    };
}

const BUILT_IN_DOCX_BLOCK_TYPES = new Set([
    'HeaderImage', 'PageBreak', 'TitlePage', 'Title',
    'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6',
    'Heading', 'SectionHeader', 'Subheading', 'Abstract', 'Keywords',
    'TableOfContents', 'TableOfFigures', 'TableOfTables', 'BlockQuote',
    'AuthorNote', 'Appendix', 'Footnote', 'Endnote', 'Note', 'Reference',
    'ReferenceHeading', 'ListItem', 'Table', 'TableCaption', 'Figure', 'FigureCaption', 'Caption',
    'Equation', 'Paragraph', 'Header', 'chart-request',
]);

function serializeModelDefinedBlock(block: any): string {
    const metadata = block?.metadata && typeof block.metadata === 'object' && !Array.isArray(block.metadata)
        ? block.metadata as Record<string, unknown>
        : {};
    const label = String(metadata.label ?? metadata.title ?? humanizeSemanticLabel(block?.type)).trim();
    const text = String(block?.text ?? metadata.description ?? metadata.summary ?? metadata.content ?? '').trim();
    const rows = Array.isArray(metadata.rows)
        ? metadata.rows.filter(row => row && typeof row === 'object' && !Array.isArray(row)) as Array<Record<string, unknown>>
        : [];
    const columns = Array.isArray(metadata.columns)
        ? metadata.columns
            .map(column => typeof column === 'string'
                ? column.trim()
                : typeof column === 'object' && column
                    ? String((column as Record<string, unknown>).key ?? (column as Record<string, unknown>).name ?? '').trim()
                    : '')
            .filter(Boolean)
        : [...new Set(rows.flatMap(row => Object.keys(row)))];
    const rowText = rows.length > 0 && columns.length > 0
        ? [columns.map(humanizeSemanticLabel).join(' | '), ...rows.map(row => columns.map(column => String(row[column] ?? '')).join(' | '))].join('\n')
        : '';
    const metadataText = getSemanticMetadataEntries(metadata)
        .map(entry => `${entry.label}: ${entry.value}`)
        .join('\n');
    return [label, text, rowText, metadataText]
        .filter((value, index, values) => Boolean(value) && values.indexOf(value) === index)
        .join('\n');
}

function hasModelDefinedBlocks(blocks: any[]): boolean {
    return blocks.some(block =>
        typeof block?.type === 'string'
        && !BUILT_IN_DOCX_BLOCK_TYPES.has(block.type)
    );
}

function normalizeSourceType(ref: ReferenceMetadata): string {
    const type = typeof ref.type === 'string' ? ref.type.trim() : '';
    const wordSourceTypes = new Set([
        'Book',
        'BookSection',
        'JournalArticle',
        'ArticleInAPeriodical',
        'ConferenceProceedings',
        'Report',
        'SoundRecording',
        'Performance',
        'Art',
        'DocumentFromInternetSite',
        'InternetSite',
        'Film',
        'Interview',
        'Patent',
        'ElectronicSource',
        'Case',
        'Misc',
    ]);

    // Word has a closed vocabulary, but it must not reinterpret a source selected
    // by the model. An absent or unsupported type is serialized as Misc rather
    // than silently promoted to Book, Report, or InternetSite.
    return wordSourceTypes.has(type) ? type : 'Misc';
}

function normalizeYear(year?: string): string {
    // The model/user owns localized values such as no-date markers.  A renderer
    // may normalize whitespace, but must not translate `n.d.`, `s.f.` or any
    // equivalent into a guessed document language.
    return typeof year === 'string' ? year.trim() : '';
}

function sanitizeDoi(doi?: string): string {
    if (!doi) return '';
    return doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
}

function getReferenceSortKey(ref: ReferenceMetadata): string {
    return [ref.author ?? '', normalizeYear(ref.year), ref.title ?? '']
        .join('|')
        .toLocaleLowerCase();
}

function isReferenceHeadingBlock(block: any): boolean {
    if (!block || typeof block !== 'object') return false;
    if (block.type === 'ReferenceHeading') return true;
    const metadata = block.metadata && typeof block.metadata === 'object' && !Array.isArray(block.metadata)
        ? block.metadata as Record<string, unknown>
        : {};
    const role = [metadata.semanticRole, metadata.role, metadata.kind]
        .find(value => typeof value === 'string');
    const normalized = typeof role === 'string' ? role.trim().toLocaleLowerCase() : '';
    return normalized === 'reference-heading' || normalized === 'bibliography-heading';
}

function splitAuthors(author: string): Array<{ last?: string; first?: string; corporate?: string }> {
    if (!author?.trim()) return [];
    
    // Si hay punto y coma, dividimos por ahí primero para manejar múltiples autores corporativos
    if (author.includes(';')) {
        const parts = author.split(';').map(a => a.trim()).filter(Boolean);
        if (parts.length > 1) {
            return parts.flatMap(p => splitAuthors(p));
        }
    }

    const normalized = author
        .replace(/\s+&\s+/g, ', ')
        .replace(/\s+and\s+/gi, ', ')
        .replace(/\s+/g, ' ')
        .trim();

    const commaParts = normalized.split(',').map(part => part.trim()).filter(Boolean);
    const matches: Array<{ last?: string; first?: string }> = [];
    for (let index = 0; index < commaParts.length - 1; index += 2) {
        const last = commaParts[index];
        const first = commaParts[index + 1];
        if (!last || !/^([A-Z]\.\s*)+$/i.test(first)) {
            matches.length = 0;
            break;
        }
        matches.push({ last, first });
    }

    if (matches.length > 0) return matches;
    return author.trim() ? [{ corporate: author.trim() }] : [];
}

// Resuelve autores desde metadata: usa el array estructurado si existe, parsea el string si no.
function resolveAuthors(ref: { author?: string; authors?: AuthorEntry[] }): AuthorEntry[] {
    if (ref.authors && ref.authors.length > 0) return ref.authors;
    if (ref.author?.trim()) return splitAuthors(ref.author);
    return [];
}

function normalizeCitationKey(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\bet\s+al\.?/gi, 'et al')
        .replace(/\./g, '') // remove periods entirely
        .replace(/["“””'()\[\],:;/\u2013\u2014\u2015-]+/g, ' ')  // dashes, slash, hyphen → space
        .replace(/\s*&\s*/g, ' ')          // treat & as space
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase()
        .replace(/\b(?:y|e|and)\b/g, '')   // remove Spanish/English conjunctions
        .replace(/\s+/g, ' ')
        .trim();
}

function getCorporateCitationAliases(corporate: string): string[] {
    const aliases = new Set<string>();
    const cleanedCorporate = corporate.trim().replace(/\.$/, '');

    // Extraer sigla explícita entre corchetes [CCCE] o paréntesis (CEPAL)
    const bracketedAbbrev = cleanedCorporate.match(/[\[(]([A-ZÁÉÍÓÚÜÑA-Z]{2,15})[\])]/)?.[1];
    if (bracketedAbbrev) {
        aliases.add(bracketedAbbrev);
    }
    const mixedCaseBracketedAbbrev = cleanedCorporate.match(/[\[(]([A-Za-z\u00C0-\u024F]{2,15})[\])]/)?.[1];
    if (mixedCaseBracketedAbbrev) {
        aliases.add(mixedCaseBracketedAbbrev);
    }

    const words = cleanedCorporate
        .split(/\s+/)
        .map(word => word.replace(/[^A-Za-zÁ-ÚÑá-úñ]/g, ''))
        .filter(Boolean);
    const significantWords = words.filter(word => !/^(de|del|la|las|los|y|e|and|of|the)$/i.test(word));

    aliases.add(cleanedCorporate);

    if (significantWords.length >= 2) {
        const explicitAbbrev = bracketedAbbrev ?? mixedCaseBracketedAbbrev;
        const acronymWords = explicitAbbrev
            ? significantWords.filter(word => word.toUpperCase() !== explicitAbbrev.toUpperCase())
            : significantWords;
        if (acronymWords.length >= 2) {
            const letters = acronymWords.map(word => word[0].toUpperCase());
            aliases.add(letters.join(''));
            for (let i = 2; i < letters.length; i++) {
                aliases.add(letters.slice(0, i).join(''));
            }
        }
    }

    if (significantWords.length >= 2 && significantWords[0].length >= 3) {
        aliases.add(
            `${significantWords[0].slice(0, 3)}${significantWords.slice(1).map(word => word[0].toUpperCase()).join('')}`
        );
    }

    return [...aliases];
}

function getReferenceCitationAliases(ref: ReferenceMetadata): string[] {
    if (!ref.author?.trim()) return [];

    const authors = resolveAuthors(ref);
    if (authors.length === 0) return [];

    // Si solo hay uno y es corporativo, usamos el método especializado que incluye siglas/acrónimos
    if (authors.length === 1 && authors[0].corporate) {
        return getCorporateCitationAliases(authors[0].corporate);
    }

    const aliases = new Set<string>();
    // Obtenemos los apellidos (o nombres corporativos) de todos los autores
    const rawSurnames = authors
        .map(author => author.last?.trim() || author.corporate?.trim())
        .filter((surname): surname is string => Boolean(surname));
    
    // Deduplicar autores idénticos si aparecen (p.ej. "Univ. de los Andes; Univ. de los Andes")
    const surnames = Array.from(new Set(rawSurnames));

    if (surnames.length > 0) aliases.add(surnames[0]);
    if (surnames.length >= 2) {
        aliases.add(`${surnames[0]} & ${surnames[1]}`);
        aliases.add(`${surnames[0]} and ${surnames[1]}`);
        aliases.add(`${surnames[0]} y ${surnames[1]}`);
        // Also register "et al." alias for 2-author references as a fallback
        aliases.add(`${surnames[0]} et al.`);
    }
    if (surnames.length >= 3) {
        aliases.add(`${surnames[0]} et al.`);
    }

    return [...aliases];
}

function buildCenteredTitlePageParagraphs(value: string, opts?: { bold?: boolean; pageBreakAfterLast?: boolean; size?: number; spacing?: any }): Paragraph[] {
    const lines = value
        .split(/\n+/)
        .map(line => line.trim())
        .filter(Boolean);

    if (lines.length === 0) {
        const children = [new TextRun({ text: '', font: 'Times New Roman', size: opts?.size ?? 24 })];
        if (opts?.pageBreakAfterLast) {
            children.push(new PageBreak());
        }
        return [new Paragraph({ children, spacing: opts?.spacing ?? { line: 480, lineRule: 'auto', before: 0, after: 0 }, alignment: AlignmentType.CENTER })];
    }

    return lines.map((line, index) => {
        const children = [new TextRun({ text: line, font: 'Times New Roman', size: opts?.size ?? 24, bold: opts?.bold === true })];
        if (opts?.pageBreakAfterLast && index === lines.length - 1) {
            children.push(new PageBreak());
        }
        return new Paragraph({
            children,
            spacing: opts?.spacing ?? { line: 480, lineRule: 'auto', before: 0, after: 0 },
            alignment: AlignmentType.CENTER,
        });
    });
}

/** Renders an APA professional author note within the title page. */
function buildAuthorNoteTitlePageParagraphs(value: string, label: string, spacing: any): Paragraph[] {
    const body = value.trim();
    if (!body) return [];

    const paragraphs = body
        .split(/\n{2,}/)
        .map(paragraph => paragraph.replace(/\s*\n\s*/g, ' ').trim())
        .filter(Boolean);

    return [
        ...(label ? [new Paragraph({
            children: [new TextRun({ text: label, font: 'Times New Roman', size: 24, bold: true })],
            spacing,
            alignment: AlignmentType.CENTER,
        })] : []),
        ...paragraphs.map(paragraph => new Paragraph({
            children: [new TextRun({ text: paragraph, font: 'Times New Roman', size: 24 })],
            spacing,
            alignment: AlignmentType.LEFT,
            indent: { firstLine: 720 },
        })),
    ];
}

function renderTitlePageValue(value: unknown): string {
    if (Array.isArray(value)) {
        return value
            .map(item => renderTitlePageValue(item))
            .filter(Boolean)
            .join('\n')
            .trim();
    }

    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const named = [record.name, record.fullName, record.full_name, record.displayName]
            .map(candidate => typeof candidate === 'string' ? candidate.trim() : '')
            .find(Boolean);
        if (named) return named;

        const family = typeof record.family === 'string' ? record.family.trim() : '';
        const given = typeof record.given === 'string' ? record.given.trim() : '';
        return [given, family].filter(Boolean).join(' ').trim();
    }

    return typeof value === 'string' ? value.trim() : '';
}

function cleanTrailingPeriod(value: string): string {
    return value.trim().replace(/\.$/, '').trim();
}

function cleanAuthorSegment(value: string): string {
    return value.trim().replace(/,\s*$/, '');
}

function getDoiFromReferenceText(text: string): string {
    const doiMatch = text.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\S+)|\b(10\.\d{4,}\/\S+)/i);
    const raw = doiMatch?.[1] ?? doiMatch?.[2] ?? '';
    return raw.replace(/[.,;)\]]+$/, '');
}

/** Extrae autor, año, título y editorial de un texto de referencia en formato APA 7. */
export function parseReferenceText(text: string): ReferenceMetadata {
    const clean = text.replace(/\*([^*]+)\*/g, '$1').trim();
    const urlMatch = clean.match(/(https?:\/\/\S+)/);
    const url = urlMatch ? urlMatch[1].replace(/[.,;)\]]+$/, '') : '';
    const doi = getDoiFromReferenceText(clean);
    const withoutUrl = clean.replace(/\s*https?:\/\/\S+/g, '').trim();
    const basicPattern = withoutUrl.match(/^(.+?)\(((?:s[./]?f\.?(?:-[a-z])?|n[./]?d\.?(?:-[a-z])?)|\d{4}\s*[a-z]?(?:,\s*[^)]+)?)\)\.\s*(.*)$/i);

    if (!basicPattern) {
        return { type: 'Misc', author: '', year: '', title: clean.slice(0, 200), publisher: '', url, doi };
    }

    const author = cleanAuthorSegment(basicPattern[1]);
    const year = basicPattern[2].trim();
    const parts = basicPattern[3]
        .split(/\.\s+/)
        .map(cleanTrailingPeriod)
        .filter(Boolean);
    const title = parts[0] ?? '';
    // This parser extracts only explicit surface fields from legacy plain text.
    // It deliberately never chooses a scholarly/source category from keywords,
    // URLs, punctuation, or layout. The model supplies metadata.type when it
    // knows the source; Misc is Word's neutral interoperable fallback.
    return {
        type: 'Misc',
        author,
        year,
        title,
        ...(parts.length === 2 ? { publisher: parts[1] } : {}),
        url,
        doi,
    };
}

/**
 * Parsea texto con marcadores markdown inline (*italic*, **bold**) y devuelve TextRuns.
 * Usado para ecuaciones donde las variables deben ir en cursiva y vectores en negrita.
 */
function _parseMarkdownRuns(
    text: string,
    baseProps: { font: string; size: number; color?: string }
): TextRun[] {
    const runs: TextRun[] = [];
    // Regex: captura **bold**, *italic*, o texto literal
    const regex = /\*\*([^*]+)\*\*|\*([^*]+)\*|([^*]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        if (match[1] !== undefined) {
            runs.push(new TextRun({ text: match[1], ...baseProps, bold: true }));
        } else if (match[2] !== undefined) {
            runs.push(new TextRun({ text: match[2], ...baseProps, italics: true }));
        } else if (match[3] !== undefined) {
            runs.push(new TextRun({ text: match[3], ...baseProps }));
        }
    }
    return runs;
}

/**
 * Convierte el texto de un bloque en un array de TextRun / SimpleField.
 * Detecta citas APA en paréntesis — ej. (García, 2023) — y las convierte en
 * campos CITATION de Word que el gestor de fuentes puede reconocer.
 */
/** A run, a Word field (citation) or a hyperlink: everything a paragraph can hold inline. */
type InlineRun = TextRun | SimpleField | ExternalHyperlink;

type ExplicitCitationMatch = {
    start: number;
    end: number;
    text: string;
    tags: string[];
};

function buildWordCitationInstruction(tags: string[], citationLcid = ''): string {
    const [firstTag, ...additionalTags] = tags;
    if (!firstTag) return '';
    const lcidSwitch = citationLcid ? ` \\l ${citationLcid}` : '';
    return ` CITATION ${firstTag}${lcidSwitch}${additionalTags.map(tag => ` \\m ${tag}`).join('')} `;
}

/**
 * Matches only citations the model explicitly declared.  The literal is
 * preserved verbatim; the source ID is a technical link to the Word source,
 * not a linguistic classification of that literal.
 */
function resolveExplicitCitationMatches(
    text: string,
    citationPresentation: CitationPresentationResolution,
    sourceTagMap: Map<string, string>,
): ExplicitCitationMatch[] {
    if (!citationPresentation.declared) return [];

    const matches: ExplicitCitationMatch[] = [];
    let searchFrom = 0;
    for (const citation of citationPresentation.citations) {
        const tags = citation.sourceIds
            .map(sourceId => sourceTagMap.get(sourceId))
            .filter((tag): tag is string => Boolean(tag));
        const uniqueTags = Array.from(new Set(tags));
        if (uniqueTags.length === 0) continue;

        // `start` is a disambiguator for repeated literals in the original
        // block.  Some render targets (an inline heading, a table cell, or a
        // figure note) pass only a semantic fragment of that block.  Retain a
        // valid explicit offset, but fall back to the literal in that fragment
        // rather than dropping a model-declared Word citation field.
        const declaredStart = citation.start;
        const start = declaredStart !== undefined
            && declaredStart >= searchFrom
            && text.slice(declaredStart, declaredStart + citation.text.length) === citation.text
            ? declaredStart
            : text.indexOf(citation.text, searchFrom);
        const end = start + citation.text.length;
        if (start < searchFrom || start < 0 || text.slice(start, end) !== citation.text) continue;

        matches.push({ start, end, text: citation.text, tags: uniqueTags });
        searchFrom = end;
    }

    return matches;
}

function renderExplicitCitationRuns(
    text: string,
    citationPresentation: CitationPresentationResolution,
    sourceTagMap: Map<string, string>,
    citationLcid: string,
    renderLiteral: (literal: string) => InlineRun[],
): InlineRun[] {
    const matches = resolveExplicitCitationMatches(text, citationPresentation, sourceTagMap);
    if (matches.length === 0) return renderLiteral(text);

    const runs: InlineRun[] = [];
    let last = 0;
    for (const match of matches) {
        if (match.start > last) runs.push(...renderLiteral(text.slice(last, match.start)));
        runs.push(new SimpleField(buildWordCitationInstruction(match.tags, citationLcid), match.text));
        last = match.end;
    }
    if (last < text.length) runs.push(...renderLiteral(text.slice(last)));
    return runs.length > 0 ? runs : renderLiteral(text);
}

function parseCitationRuns(
    text: string,
    tagMap: Map<string, string>,  // "García_2023" → "Ref1"
    runProps: { font: string; size: number; bold?: boolean; italics?: boolean; color?: string },
    citationLcid = '',
    citationPresentation?: CitationPresentationResolution,
    sourceTagMap: Map<string, string> = new Map(),
): InlineRun[] {
    // A Word citation field is a semantic transformation.  It is therefore
    // created only from the model-authored citation contract.  Visible text
    // that merely resembles an APA/IEEE citation remains literal.
    if (!citationPresentation?.declared) return [new TextRun({ text, ...runProps })];
    const explicitRuns = renderExplicitCitationRuns(
        text,
        citationPresentation,
        sourceTagMap,
        citationLcid,
        literal => [new TextRun({ text: literal, ...runProps })],
    );
    // Arrays cannot have a negative length.  Keeping this as a runtime guard
    // lets TypeScript continue checking the quarantined legacy code below.
    if (explicitRuns.length >= 0) return explicitRuns;

    /* istanbul ignore next -- legacy parser retained temporarily below this
       hard boundary for source-history readability; it is unreachable. */

    // APA 7 une el sufijo de año a la fecha (2026a). Normalizar aquí también
    // protege exportaciones directas que no pasaron por normalizeBlocksSpacing.
    text = text.replace(/\b(\d{4})\s+([a-z])\b/gi, '$1$2');

    interface CiteMatch { start: number; end: number; fullText: string; instr: string; isNarrative?: boolean; authorText?: string; yearText?: string; }

    function getAuthorCueCandidates(authorCue: string): string[] {
        const normalized = normalizeCitationKey(authorCue);
        const candidates = new Set<string>();
        const words = normalized.split(' ').filter(Boolean);

        if (normalized) candidates.add(normalized);

        // Fallback: primary author surname (first word)
        if (words.length > 0) {
            candidates.add(words[0]);
            candidates.add(`${words[0]} et al`);
        }

        for (let start = 1; start < words.length; start++) {
            candidates.add(words.slice(start).join(' '));
        }

        // Fallback: if the cue ends with "et al", also try the bare surname without it.
        // This handles cases where the reference metadata has fewer authors than expected
        // (e.g. only 2 authors stored) so the "et al." alias was never added to tagMap.
        if (/\bet\s+al\b/.test(normalized)) {
            const withoutEtAl = normalized.replace(/\s+et\s+al\s*$/, '').trim();
            if (withoutEtAl) candidates.add(withoutEtAl);
        }

        return [...candidates].filter(Boolean);
    }

    function resolveCitationTags(authorCue: string, years: string[]): string[] {
        const resolvedTags: string[] = [];
        const authorCandidates = getAuthorCueCandidates(authorCue);

        for (const year of years) {
            // Normalize year to match tagMap keys (e.g. 's.f.-a' → 'sfa', 'n.d.-b' → 'ndb', '2023' → '2023')
            const normYear = year.toLowerCase().replace(/[\s.]/g, '').replace(/-([a-z])$/, '$1');
            let found = false;

            for (const candidate of authorCandidates) {
                const withYear = tagMap.get(`${candidate}_${normYear}`) ?? tagMap.get(`${candidate}_${year}`);
                if (withYear) {
                    if (!resolvedTags.includes(withYear)) resolvedTags.push(withYear);
                    found = true;
                    break;
                }

                const withoutYear = tagMap.get(candidate);
                if (withoutYear) {
                    if (!resolvedTags.includes(withoutYear)) resolvedTags.push(withoutYear);
                    found = true;
                    break;
                }
            }

            if (!found) {
                // Prefix-match fallback for corporate/institutional names and compound surnames:
                // "Bedoya et al." → tries "bedoya" against "bedoya giraldo_2024" (compound surname)
                // "Cámara de Comercio" → tries against "camara de comercio de bogota_2024"
                const normalizedCue = normalizeCitationKey(authorCue);
                if (normalizedCue.length >= 4) {
                    const cueVariants = [normalizedCue];
                    if (/\bet\s+al\b/.test(normalizedCue)) {
                        const bare = normalizedCue.replace(/\s+et\s+al\s*$/, '').trim();
                        if (bare.length >= 3) cueVariants.push(bare);
                    }
                    const yearSuffix = normYear ? `_${normYear}` : '';
                    for (const cueVar of cueVariants) {
                        for (const [key, tag] of tagMap.entries()) {
                            if (yearSuffix && !key.endsWith(yearSuffix)) continue;
                            const keyName = yearSuffix ? key.slice(0, -yearSuffix.length) : key;
                            if (keyName.startsWith(cueVar + ' ') || cueVar.startsWith(keyName + ' ')) {
                                if (!resolvedTags.includes(tag)) resolvedTags.push(tag);
                                found = true;
                                break;
                            }
                        }
                        if (found) break;
                    }
                }
            }
        }

        return resolvedTags;
    }


    // Construye la instrucción CITATION para uno o varios autores separados por ";"
    function buildInstr(inner: string): string | null {
        const parts = inner.split(';').map(s => s.trim());
        const tags: string[] = [];
        for (const part of parts) {
            const yearM = part.match(/(?<=^|[\s([<,;])([sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)(?=[\s,);:\.\]>]|$)/i);
            const year = yearM?.[1] ?? '';
            const authorCue = (year ? part.slice(0, part.lastIndexOf(year)) : part).replace(/,?\s*$/, '').trim();
            const rTags = resolveCitationTags(authorCue, year ? [year] : []);
            for (const t of rTags) {
                if (!tags.includes(t)) tags.push(t);
            }
        }
        if (tags.length === 0) return null;
        const lcidSwitch = citationLcid ? ` \\l ${citationLcid}` : '';
        return ` CITATION ${tags[0]}${lcidSwitch} ${tags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ';
    }

    const allMatches: CiteMatch[] = [];

    // Patrón 1 — Cita parentética: (García, 2023) / (García & López, 2023) / (García, 2023; López, 2021)
    // Permite siglas entre paréntesis dentro del nombre: (American Society of Hematology (ASH), 2018)
    const PAREN_RE = /\((["“”]?[A-ZÁ-ÚÑa-zá-úñ][^\d()]{0,140}(?:\([^()]*\)[^\d()]{0,60})*,\s*(?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)(?:[,;][^)]+)?)\)/g;
    let m: RegExpExecArray | null;
    while ((m = PAREN_RE.exec(text)) !== null) {
        const instr = buildInstr(m[1]);
        if (instr) allMatches.push({ start: m.index, end: m.index + m[0].length, fullText: m[0], instr });
    }

    // Patrón 2 — cita narrativa.  El runtime no excluye términos por idioma;
    // las decisiones semánticas de cita pertenecen al JSON/modelo.
    // Word pattern: uppercase-start OR camelCase (eCommerce, iPhone) OR connector words. Added / for institutional names.
    const NARR_RE = /(["“”]?(?:[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|[a-záúñ][A-Za-zÁ-ÚÑá-úñ’’./-]*[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|de|del|de la|de las|de los|van|von|da|do|dos|la|las|los|y|&|et al\.)+(?:(?:\s+|\s+-\s+)(?:[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|[a-záúñ][A-Za-zÁ-ÚÑá-úñ’’./-]*[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|de|del|de la|de las|de los|van|von|da|do|dos|la|las|los|y|&|et al\.))*["“”]?)\s+(\((?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)[^)]*\))/g;
    while ((m = NARR_RE.exec(text)) !== null) {
        if (allMatches.some(mx => m!.index < mx.end && m!.index + m![0].length > mx.start)) continue;

        // Extraer todos los años posibles de los paréntesis para soporte multi-referencia narrativo
        const yearsMatches = m[2].matchAll(/(?<=^|[\s([<,;])([sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)(?=[\s,);:\.\]>]|$)/gi);
        const years = Array.from(yearsMatches).map(ym => ym[1]);
        if (years.length === 0) continue;

        const resolvedTags = resolveCitationTags(m[1], years);
        if (resolvedTags.length > 0) {
            allMatches.push({
                start: m.index,
                end: m.index + m[0].length,
                fullText: m[0],
                // Generar instrucción multi-fuente si hay varios tags
                instr: ` CITATION ${resolvedTags[0]}${citationLcid ? ` \\l ${citationLcid}` : ''} \\n ${resolvedTags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ',
                isNarrative: true,
                authorText: m[1],
                yearText: m[2],
            });
        }
    }

    // Patrón 3 — Cita narrativa con sigla entre corchetes: "Nombre Largo [SIGLA] (año)"
    // Cubre casos como "Comisión Económica para América Latina y el Caribe [CEPAL] (s.f.)"
    const BRACKET_NARR_RE = /([A-ZÁ-ÚÑa-zá-úñ][^[\]().]{2,120}\[[A-ZÁÉÍÓÜÑA-Z]{1,15}\])\s+(\((?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)[^)]*\))/g;
    while ((m = BRACKET_NARR_RE.exec(text)) !== null) {
        if (allMatches.some(mx => m!.index < mx.end && m!.index + m![0].length > mx.start)) continue;
        
        const yearsMatches = m[2].matchAll(/(?<=^|[\s([<,;])([sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)(?=[\s,);:\.\]>]|$)/gi);
        const years = Array.from(yearsMatches).map(ym => ym[1]);
        if (years.length === 0) continue;

        const resolvedTags = resolveCitationTags(m[1], years);
        if (resolvedTags.length > 0) {
            allMatches.push({
                start: m.index,
                end: m.index + m[0].length,
                fullText: m[0],
                instr: ` CITATION ${resolvedTags[0]}${citationLcid ? ` \\l ${citationLcid}` : ''} \\n ${resolvedTags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ',
                isNarrative: true,
                authorText: m[1],
                yearText: m[2],
            });
        }
    }

    allMatches.sort((a, b) => a.start - b.start);

    const runs: (TextRun | SimpleField)[] = [];
    let last = 0;
    for (const cm of allMatches) {
        if (cm.start < last) continue; // solapamiento, saltar
        if (cm.start > last) runs.push(new TextRun({ text: text.slice(last, cm.start), ...runProps }));
        if (cm.isNarrative) {
            // Extraer el autor en un TextRun normal y delegar solo el año al campo interactivo
            // gracias al switch \n añadido en cm.instr que suprime el autor
            runs.push(new TextRun({ text: cm.authorText + ' ', ...runProps }));
            runs.push(new SimpleField(cm.instr, cm.yearText!));
            runs.push(new TextRun({ text: cm.fullText, ...runProps, vanish: true }));
        } else {
            runs.push(new SimpleField(cm.instr, cm.fullText));
        }
        last = cm.end;
    }
    if (last < text.length) runs.push(new TextRun({ text: text.slice(last), ...runProps }));

    return runs.length > 0 ? runs : [new TextRun({ text, ...runProps })];
}

/**
 * Splits text on **bold** and *italic* markdown markers, then calls parseCitationRuns
 * on each segment with the appropriate runProps. Handles inline variable formatting
 * that the AI generates for paragraph text (e.g. *N*, **v**).
 */
const LINK_COLOR = '0563C1';

/** Lets Word break a long visible URL at its separators without altering the link target. */
function withUrlBreakOpportunities(url: string): string {
    return url.replace(/(https?:\/\/)|([/\-_?&=#.])/g, (match, scheme) => (scheme ? match : `\u200B${match}`));
}

const DEFAULT_HIGHLIGHT_FILL = 'FFFF00';

/**
 * Renders a text fragment with the shared inline grammar (see inlineMarks.ts),
 * so Word shows exactly the marks the Canvas shows.
 */
function parseMarkdownLiteralRuns(
    text: string,
    baseRunProps: { font: string; size: number; bold?: boolean; italics?: boolean; color?: string },
): InlineRun[] {
    const result: InlineRun[] = [];
    for (const segment of parseInlineMarks(text)) {
        const runProps = {
            ...baseRunProps,
            ...(segment.bold ? { bold: true } : {}),
            ...(segment.italic ? { italics: true } : {}),
            ...(segment.underline ? { underline: { type: UnderlineType.SINGLE } } : {}),
            ...(segment.strike ? { strike: true } : {}),
            ...(segment.superscript ? { superScript: true } : {}),
            ...(segment.subscript ? { subScript: true } : {}),
            ...(segment.color ? { color: segment.color } : {}),
            ...(segment.highlight
                ? { shading: { type: ShadingType.CLEAR, fill: segment.highlight === true ? DEFAULT_HIGHLIGHT_FILL : segment.highlight, color: 'auto' } }
                : {}),
        };
        if (segment.href) {
            result.push(new ExternalHyperlink({
                // Reference URLs carry zero-width break opportunities in the visible text, never in the target.
                link: segment.href.replace(/​/g, ''),
                children: [new TextRun({
                    text: segment.text === segment.href ? withUrlBreakOpportunities(segment.text) : segment.text,
                    ...runProps,
                    color: segment.color ?? LINK_COLOR,
                    underline: { type: UnderlineType.SINGLE },
                })],
            }));
        } else {
            result.push(new TextRun({ text: segment.text, ...runProps }));
        }
    }
    return result.length > 0 ? result : [new TextRun({ text, ...baseRunProps })];
}

function parseMarkdownAndCitationRuns(
    text: string,
    tagMap: Map<string, string>,
    baseRunProps: { font: string; size: number; bold?: boolean; italics?: boolean; color?: string },
    citationLcid = '',
    citationPresentation?: CitationPresentationResolution,
    sourceTagMap: Map<string, string> = new Map(),
): InlineRun[] {
    if (!citationPresentation?.declared) return parseMarkdownLiteralRuns(text, baseRunProps);
    const explicitRuns = renderExplicitCitationRuns(
        text,
        citationPresentation,
        sourceTagMap,
        citationLcid,
        literal => parseMarkdownLiteralRuns(literal, baseRunProps),
    );
    if (explicitRuns.length >= 0) return explicitRuns;

    /* istanbul ignore next -- unreachable legacy inference; see the explicit
       contract boundary above. */

    const result: (TextRun | SimpleField)[] = [];
    const regex = /\*\*([^*]+)\*\*|\*([^*\n]+)\*|\^([^^]+)\^/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        if (match.index > last) {
            result.push(...parseCitationRuns(text.slice(last, match.index), tagMap, baseRunProps, citationLcid));
        }
        if (match[1] !== undefined) {
            // **bold**
            result.push(...parseCitationRuns(match[1], tagMap, { ...baseRunProps, bold: true }, citationLcid));
        } else if (match[2] !== undefined) {
            // *italic*
            result.push(...parseCitationRuns(match[2], tagMap, { ...baseRunProps, italics: true }, citationLcid));
        } else if (match[3] !== undefined) {
            // ^superscript^
            result.push(new TextRun({ text: match[3], ...baseRunProps, superScript: true }));
        }
        last = match.index + match[0].length;
    }
    if (last < text.length) {
        result.push(...parseCitationRuns(text.slice(last), tagMap, baseRunProps, citationLcid));
    }
    return result.length > 0 ? result : [new TextRun({ text, ...baseRunProps })];
}

const LIST_LEVEL_FORMATS: Record<ListStyle, (typeof LevelFormat)[keyof typeof LevelFormat]> = {
    bullet: LevelFormat.BULLET,
    decimal: LevelFormat.DECIMAL,
    'lower-alpha': LevelFormat.LOWER_LETTER,
    'upper-alpha': LevelFormat.UPPER_LETTER,
    'lower-roman': LevelFormat.LOWER_ROMAN,
    'upper-roman': LevelFormat.UPPER_ROMAN,
};

/**
 * Native Word numbering for the lists of an APA / IEEE document: one definition per list style (and
 * custom first number), nine levels each, hanging 0.5 in deeper per level. Word then owns the numbers,
 * the user keeps editing the list in Word, and re-importing the file recovers it as a list.
 */
function buildListNumberingConfig(markers: Map<number, ListMarker>, font: string, size: number) {
    const samples = new Map<string, ListMarker>();
    for (const marker of markers.values()) {
        if (!samples.has(marker.reference)) samples.set(marker.reference, marker);
    }
    if (samples.size === 0) return undefined;
    return {
        config: [...samples.entries()].map(([reference, sample]) => ({
            reference,
            levels: Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => ({
                level,
                format: LIST_LEVEL_FORMATS[sample.style],
                text: sample.style === 'bullet' ? LIST_BULLETS[level % LIST_BULLETS.length] : `%${level + 1}.`,
                alignment: AlignmentType.LEFT,
                start: sample.start,
                style: {
                    paragraph: { indent: { left: 720 * (level + 1), hanging: 720 } },
                    run: { font, size },
                },
            })),
        })),
    };
}

/** Text width of a Letter page with 1 in margins (APA / IEEE tables). */
const APA_TABLE_TEXT_WIDTH_TWIPS = 9360;

function buildTableBlock(
    block: any,
    tableIndex: number,
    tagMap: Map<string, string>,
    sourceTagMap: Map<string, string>,
    presentationContext: ReturnType<typeof resolveDocumentPresentation>,
    profile: DocxFormatProfile,
): any[] {
    const text = block.text || '';
    const m = block.metadata || {};
    const isIeee = profile.isIeee;
    const citationLcid = resolveWordCitationLcid(presentationContext);
    const citationPresentation = resolveCitationPresentation(block);
    const runSize = profile.table.runSize;
    const paragraphSpacing = profile.table.spacing;

    const rows = parsePipeTableRows(text) ?? [];

    if (rows.length === 0) return text
        ? [new Paragraph({
            children: parseMarkdownAndCitationRuns(
                text,
                tagMap,
                { font: profile.font, size: runSize },
                citationLcid,
                citationPresentation,
                sourceTagMap,
            ),
            spacing: paragraphSpacing,
        })]
        : [];

    // APA 7 §7.14: columnas numéricas se alinean a la derecha.
    const isNumericPattern = /^[-−]?[\d,]+(\.\d+)?(%|°)?$|^[-−]?\d+[–—-]\d+$|^\.\d+$/;
    const numCols = rows[0]?.length ?? 0;
    const dataRowsForAlign = rows.slice(1);
    const isNumericCol = Array.from({ length: numCols }, (_, ci) => {
        if (ci === 0) return false;
        const filled = dataRowsForAlign.map(r => (r[ci] ?? '').trim()).filter(v => v !== '' && v !== '—' && v !== '-');
        if (filled.length === 0) return false;
        return filled.filter(v => isNumericPattern.test(v)).length / filled.length >= 0.5;
    });

    const layout = resolveTableLayout(block, rows)!;
    const headerRowCount = getHeaderRowCount(layout);
    const lineBorder = { style: BorderStyle.SINGLE, size: 1, color: "000000" };
    const noBorder = { style: BorderStyle.NONE };
    const alignmentOf: Record<CellAlign, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
        left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT,
    };
    // Declared relative widths become fixed column widths over the text width (Letter, 1 in margins).
    const columnWidthsTwips = layout.widths.length === layout.columnCount
        ? (() => {
            const total = layout.widths.reduce((sum, width) => sum + width, 0);
            const scaled = layout.widths.map(width => Math.round((APA_TABLE_TEXT_WIDTH_TWIPS * width) / total));
            scaled[scaled.length - 1] += APA_TABLE_TEXT_WIDTH_TWIPS - scaled.reduce((sum, width) => sum + width, 0);
            return scaled;
        })()
        : undefined;

    const elementRows = layout.rows.map((rowCells, rowIndex: number) => {
        const isHeaderRow = rowIndex < headerRowCount;
        return new TableRow({
            ...(isHeaderRow ? { tableHeader: true } : {}),
            children: rowCells.map(cell => {
                const isHeader = cell.row < headerRowCount;
                const lastRow = cell.row + cell.rowSpan - 1;
                const defaultAlignment = isNumericCol[cell.col]
                    ? AlignmentType.RIGHT
                    : cell.col === 0 ? AlignmentType.LEFT : AlignmentType.CENTER;
                const closesHeader = isHeader && lastRow === headerRowCount - 1;
                const closesTable = !isHeader && lastRow === layout.rowCount - 1;
                const widthTwips = columnWidthsTwips
                    ? columnWidthsTwips.slice(cell.col, cell.col + cell.colSpan).reduce((sum, width) => sum + width, 0)
                    : undefined;
                return new TableCell({
                    children: [
                        new Paragraph({
                            children: parseMarkdownAndCitationRuns(cell.text, tagMap, {
                                font: profile.font,
                                size: runSize,
                                bold: isHeader || cell.bold === true,
                                ...(cell.italic ? { italics: true } : {}),
                                ...(cell.color ? { color: cell.color } : {}),
                            }, citationLcid, citationPresentation, sourceTagMap),
                            alignment: cell.align ? alignmentOf[cell.align] : defaultAlignment,
                            spacing: paragraphSpacing,
                        })
                    ],
                    ...(cell.colSpan > 1 ? { columnSpan: cell.colSpan } : {}),
                    ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
                    ...(widthTwips ? { width: { size: widthTwips, type: WidthType.DXA } } : {}),
                    ...(cell.fill ? { shading: { type: ShadingType.CLEAR, fill: cell.fill, color: 'auto' } } : {}),
                    margins: { top: 60, bottom: 60, left: 90, right: 90 },
                    verticalAlign: VerticalAlign.TOP,
                    borders: {
                        top: cell.row === 0 && isHeader ? lineBorder : noBorder,
                        bottom: closesHeader || closesTable ? lineBorder : noBorder,
                        left: noBorder,
                        right: noBorder,
                    },
                });
            }),
        });
    });

    const docxTable = new Table({
        rows: elementRows,
        ...(columnWidthsTwips
            ? { width: { size: APA_TABLE_TEXT_WIDTH_TWIPS, type: WidthType.DXA }, columnWidths: columnWidthsTwips, layout: TableLayoutType.FIXED }
            : { width: { size: 100, type: WidthType.PERCENTAGE } }),
        borders: {
            top: { style: BorderStyle.NONE },
            bottom: { style: BorderStyle.NONE },
            left: { style: BorderStyle.NONE },
            right: { style: BorderStyle.NONE },
            insideVertical: { style: BorderStyle.NONE },
            insideHorizontal: { style: BorderStyle.NONE },
        },
    });

    const caption = resolveCaptionPresentation(block, presentationContext, 'table', tableIndex);
    const note = resolveNotePresentation(block, presentationContext);
    const captionAlignment = isIeee ? AlignmentType.CENTER : AlignmentType.LEFT;
    const buildCaptionParagraphs = (): Paragraph[] => {
        const paragraphs: Paragraph[] = [];
        if (caption.text || caption.tocEntry) {
            paragraphs.push(new Paragraph({
                style: 'Caption',
                children: [
                    ...(caption.tocEntry ? [buildTcField(caption.tocEntry, 'T')] : []),
                    ...(caption.text ? [new TextRun({ text: caption.text, font: profile.font, size: runSize, bold: true })] : []),
                ],
                spacing: paragraphSpacing,
                alignment: captionAlignment,
            }));
        }
        if (caption.title) {
            paragraphs.push(new Paragraph({
                children: [new TextRun({ text: caption.title, font: profile.font, size: runSize, italics: !isIeee })],
                spacing: paragraphSpacing,
                alignment: captionAlignment,
            }));
        }
        return paragraphs;
    };

    const docxContent: any[] = [];
    if (caption.position !== 'below') docxContent.push(...buildCaptionParagraphs());
    docxContent.push(docxTable);
    if (caption.position === 'below') docxContent.push(...buildCaptionParagraphs());
    if (note.text) {
        const noteRuns = [
            ...(note.label ? [new TextRun({ text: `${note.label} `, font: profile.font, size: runSize, italics: !isIeee })] : []),
            ...parseCitationRuns(note.text, tagMap, { font: profile.font, size: runSize }, citationLcid, citationPresentation, sourceTagMap),
        ];
        docxContent.push(new Paragraph({ children: noteRuns, spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
    }
    // Notas específicas con superíndice (APA 7 §7.14): metadata.specificNotes = [{sup:'a', text:'...'}]
    if (Array.isArray(m.specificNotes)) {
        for (const sn of m.specificNotes as Array<{ sup: string; text: string }>) {
            const snRuns = [
                new TextRun({ text: sn.sup, font: profile.font, size: runSize, superScript: true, italics: !isIeee }),
                new TextRun({ text: ' ', font: profile.font, size: runSize }),
                ...parseCitationRuns(String(sn.text ?? ''), tagMap, { font: profile.font, size: runSize }, citationLcid, citationPresentation, sourceTagMap),
            ];
            docxContent.push(new Paragraph({ children: snRuns, spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
        }
    }

    return docxContent;
}

/**
 * IEEE 830 (SRS) table: thin grid, optional shaded header row or label
 * column (`metadata.presentation.table`), fixed column widths over the text
 * width, repeatable header row and ☐/☒ glyphs in a symbol font. Empty cells
 * are kept (the template's forms rely on them).
 */
function buildSrsTableBlock(
    block: any,
    tableIndex: number,
    tagMap: Map<string, string>,
    sourceTagMap: Map<string, string>,
    presentationContext: ReturnType<typeof resolveDocumentPresentation>,
    profile: DocxFormatProfile,
): any[] {
    const text = block.text || '';
    const citationLcid = resolveWordCitationLcid(presentationContext);
    const citationPresentation = resolveCitationPresentation(block);
    const font = profile.font;
    const size = profile.table.runSize;
    const rows = parsePipeTableRows(text) ?? [];
    const afterTable = new Paragraph({ children: [], spacing: { before: 0, after: 120, line: 240, lineRule: 'auto' } });

    if (rows.length === 0) {
        return text
            ? [new Paragraph({
                children: parseMarkdownAndCitationRuns(text, tagMap, { font, size }, citationLcid, citationPresentation, sourceTagMap),
                spacing: profile.bodySpacing,
            })]
            : [];
    }

    const options = resolveSrsTablePresentation(block);
    const columnCount = rows[0].length;
    const rawWidths = options.widths.length === columnCount && options.widths.some(width => width > 0)
        ? options.widths
        : Array.from({ length: columnCount }, () => 1);
    const widthSum = rawWidths.reduce((sum, width) => sum + width, 0);
    const columnWidths = rawWidths.map(width => Math.round((SRS_TEXT_WIDTH_TWIPS * width) / widthSum));
    columnWidths[columnWidths.length - 1] += SRS_TEXT_WIDTH_TWIPS - columnWidths.reduce((sum, width) => sum + width, 0);

    const gridBorder = { style: BorderStyle.SINGLE, size: 4, color: srsWordColor(SRS_PALETTE.gridBorder) };
    const alignments = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT } as const;
    const runsFor = (cell: string, bold: boolean, style?: { italic?: boolean; color?: string }) => cell
        .split(/([\u2610\u2611\u2612])/)
        .filter(piece => piece !== '')
        .flatMap(piece => /^[\u2610\u2611\u2612]$/.test(piece)
            ? [new TextRun({ text: piece, font: SRS_SYMBOL_FONT_FAMILY, size, bold })]
            : parseMarkdownAndCitationRuns(piece, tagMap, { font, size, bold, ...(style?.italic ? { italics: true } : {}), color: style?.color ?? '000000' }, citationLcid, citationPresentation, sourceTagMap));

    const layout = resolveTableLayout(block, rows)!;
    const headerRowTotal = options.header === 'row' ? Math.max(1, layout.headerRows ?? 1) : 0;
    const tableRows = layout.rows.map((cells, rowIndex: number) => {
        const isHeaderRow = rowIndex < headerRowTotal;
        const rowHeight = options.rowHeightsPt[rowIndex];
        return new TableRow({
            ...(isHeaderRow ? { tableHeader: true } : {}),
            cantSplit: true,
            ...(rowHeight ? { height: { value: Math.round(rowHeight * 20), rule: HeightRule.ATLEAST } } : {}),
            children: cells.map(cell => {
                const isLabelCell = options.header === 'column' && cell.col === 0;
                const inHeader = cell.row < headerRowTotal;
                const fill = cell.fill
                    ?? (inHeader ? srsWordColor(SRS_PALETTE.headerShade) : isLabelCell ? srsWordColor(SRS_PALETTE.labelShade) : undefined);
                const spanWidth = columnWidths.slice(cell.col, cell.col + cell.colSpan).reduce((sum, width) => sum + width, 0);
                return new TableCell({
                    width: { size: spanWidth, type: WidthType.DXA },
                    margins: { top: 60, bottom: 60, left: 100, right: 100 },
                    verticalAlign: VerticalAlign.TOP,
                    ...(cell.colSpan > 1 ? { columnSpan: cell.colSpan } : {}),
                    ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
                    ...(fill ? { shading: { type: ShadingType.CLEAR, fill, color: 'auto' } } : {}),
                    children: [new Paragraph({
                        children: runsFor(cell.text, cell.bold ?? (inHeader || isLabelCell), cell),
                        alignment: alignments[cell.align ?? options.align[cell.col] ?? 'left'],
                        spacing: profile.table.spacing,
                    })],
                });
            }),
        });
    });

    const table = new Table({
        width: { size: SRS_TEXT_WIDTH_TWIPS, type: WidthType.DXA },
        columnWidths,
        layout: TableLayoutType.FIXED,
        borders: { top: gridBorder, bottom: gridBorder, left: gridBorder, right: gridBorder, insideHorizontal: gridBorder, insideVertical: gridBorder },
        rows: tableRows,
    });

    const caption = hasDeclaredCaption(block)
        ? resolveCaptionPresentation(block, presentationContext, 'table', tableIndex)
        : { text: '', title: '', label: '', number: '', tocEntry: '', position: '' };
    const note = resolveNotePresentation(block, presentationContext);
    const captionBelow = caption.position === 'below';
    const captionParagraphs: Paragraph[] = caption.text || caption.title || caption.tocEntry
        ? [new Paragraph({
            style: 'Caption',
            alignment: AlignmentType.CENTER,
            keepNext: !captionBelow,
            spacing: { before: captionBelow ? 60 : 120, after: captionBelow ? 120 : 60, line: 240, lineRule: 'auto' },
            children: [
                ...(caption.tocEntry ? [buildTcField(caption.tocEntry, 'T')] : []),
                ...(caption.text ? [new TextRun({ text: caption.text, font, size: profile.figure.runSize, bold: true })] : []),
                ...(caption.title ? [new TextRun({ text: `${caption.text ? ' ' : ''}${caption.title}`, font, size: profile.figure.runSize })] : []),
            ],
        })]
        : [];
    const noteParagraphs: Paragraph[] = note.text
        ? [new Paragraph({
            spacing: { before: 0, after: 120, line: 240, lineRule: 'auto' },
            children: [
                ...(note.label ? [new TextRun({ text: `${note.label} `, font, size: profile.figure.runSize, bold: true })] : []),
                ...parseCitationRuns(note.text, tagMap, { font, size: profile.figure.runSize }, citationLcid, citationPresentation, sourceTagMap),
            ],
        })]
        : [];

    return [
        ...(captionBelow ? [] : captionParagraphs),
        table,
        ...(captionBelow ? captionParagraphs : []),
        ...noteParagraphs,
        ...(captionBelow || noteParagraphs.length > 0 ? [] : [afterTable]),
    ];
}

async function buildFigureBlock(
    block: any,
    figureIndex: number,
    tagMap: Map<string, string> = new Map(),
    sourceTagMap: Map<string, string> = new Map(),
    presentationContext: ReturnType<typeof resolveDocumentPresentation>,
    profile: DocxFormatProfile,
): Promise<any[]> {
    const m = block.metadata || {};
    const docxContent = [];
    const citationLcid = resolveWordCitationLcid(presentationContext);
    const citationPresentation = resolveCitationPresentation(block);
    const runSize = profile.figure.runSize;
    const paragraphSpacing = profile.figure.spacing;

    const caption = resolveCaptionPresentation(block, presentationContext, 'figure', figureIndex);
    const note = resolveNotePresentation(block, presentationContext);
    const alternativeText = resolveImageAlternativeText(block);
    const captionAlignment = profile.figure.centeredCaptions ? AlignmentType.CENTER : AlignmentType.LEFT;
    const buildCaptionParagraphs = (): Paragraph[] => {
        const paragraphs: Paragraph[] = [];
        if (profile.isIeee) {
            // IEEE: "Fig. 1. Caption" on a single line.
            if (!caption.text && !caption.title && !caption.tocEntry) return paragraphs;
            paragraphs.push(new Paragraph({
                style: 'Caption',
                children: [
                    ...(caption.tocEntry ? [buildTcField(caption.tocEntry, 'F')] : []),
                    ...(caption.text ? [new TextRun({ text: caption.text, font: profile.font, size: runSize })] : []),
                    ...(caption.title ? [new TextRun({ text: `${caption.text ? ' ' : ''}${caption.title}`, font: profile.font, size: runSize })] : []),
                ],
                spacing: paragraphSpacing,
                alignment: captionAlignment,
            }));
            return paragraphs;
        }
        if (caption.text || caption.tocEntry) {
            paragraphs.push(new Paragraph({
                style: 'Caption',
                children: [
                    ...(caption.tocEntry ? [buildTcField(caption.tocEntry, 'F')] : []),
                    ...(caption.text ? [new TextRun({ text: caption.text, font: profile.font, size: runSize, bold: true })] : []),
                ],
                spacing: paragraphSpacing,
                alignment: captionAlignment,
            }));
        }
        if (caption.title) {
            paragraphs.push(new Paragraph({
                children: [new TextRun({ text: caption.title, font: profile.font, size: runSize, italics: profile.figure.italicCaptionTitle })],
                spacing: paragraphSpacing,
                alignment: captionAlignment,
            }));
        }
        return paragraphs;
    };

    if (caption.position !== 'below') docxContent.push(...buildCaptionParagraphs());

    if (m.src) {
        const srcStr: string = m.src;
        // Detect MIME from data URI prefix, fallback to png
        const mimeMatch = srcStr.match(/^data:(image\/[^;]+);base64,/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/png';
        const needsConversion = mime === 'image/svg+xml' || mime === 'image/webp' || mime === 'image/avif';
        const base64Data = srcStr.includes(',') ? srcStr.split(',')[1] : srcStr;
        try {
            if (!base64Data) throw new Error('Empty base64 data');
            let buffer = Buffer.from(base64Data, 'base64');
            if (buffer.length === 0) throw new Error('Empty image buffer');
            // SVG, WebP y AVIF no los soporta Word — convertir a PNG con sharp
            if (needsConversion) {
                buffer = Buffer.from(await sharp(buffer).png().toBuffer());
            }
            const imgType: 'png' | 'jpg' | 'gif' | 'bmp' = needsConversion ? 'png' : (
                ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' } as Record<string, 'png'|'jpg'|'gif'|'bmp'>)[mime] ?? 'png'
            );
            const MAX_W = profile.figure.maxWidthPx; // APA/IEEE: 6.5in × 96dpi (carta, márgenes 1in, igual que canvas); SRS: ancho de texto A4
            const MAX_H = profile.figure.maxHeightPx;
            const dims = getImageDimensions(buffer);
            // No upscale: respetar tamaño natural si es menor que MAX_W
            const naturalW = (dims && dims.width > 0) ? dims.width : MAX_W;
            const naturalH = (dims && dims.height > 0) ? dims.height : Math.round(MAX_W * 0.6);
            let w = Math.min(MAX_W, naturalW);
            let h = Math.round(w * (naturalH / naturalW));
            // Clamp height
            if (h > MAX_H) { w = Math.round(MAX_H * (naturalW / naturalH)); h = MAX_H; }
            // Garantizar valores enteros positivos
            w = Math.max(1, Math.round(w));
            h = Math.max(1, Math.round(h));

            // Escala custom si el usuario especificó ancho (en pt)
            if (m.width && typeof m.width === 'number') {
                const scale = m.width / w;
                w = m.width;
                h = Math.round(h * scale);
            }

            // Posición flotante opcional: m.float = { h: 'left'|'right'|'center', v: 'top'|'bottom'|'center', offsetX?: pt, offsetY?: pt }
            const floatOpt = m.float as { h?: string; v?: string; offsetX?: number; offsetY?: number } | undefined;

            const horizAlignMap: Record<string, string> = { left: 'left', right: 'right', center: 'center' };
            const vertAlignMap: Record<string, string> = { top: 'top', bottom: 'bottom', center: 'center' };

            const imageRunOpts: any = {
                data: buffer,
                transformation: { width: w, height: h },
                type: imgType,
            };
            if (alternativeText.name || alternativeText.description || alternativeText.title) {
                imageRunOpts.altText = {
                    name: alternativeText.name,
                    ...(alternativeText.description ? { description: alternativeText.description } : {}),
                    ...(alternativeText.title ? { title: alternativeText.title } : {}),
                };
            }

            if (floatOpt) {
                imageRunOpts.floating = {
                    horizontalPosition: floatOpt.offsetX !== undefined
                        ? { relative: 'page', offset: floatOpt.offsetX * 914400 / 72 }
                        : { relative: 'margin', align: horizAlignMap[floatOpt.h ?? 'left'] ?? 'left' },
                    verticalPosition: floatOpt.offsetY !== undefined
                        ? { relative: 'page', offset: floatOpt.offsetY * 914400 / 72 }
                        : { relative: 'margin', align: vertAlignMap[floatOpt.v ?? 'top'] ?? 'top' },
                    wrap: { type: 'square', side: 'bothSides' },
                    margins: { top: 91440, bottom: 91440, left: 114300, right: 114300 },
                    allowOverlap: false,
                    lockAnchor: false,
                };
            }

            docxContent.push(new Paragraph({
                children: [new ImageRun(imageRunOpts)],
                alignment: floatOpt ? AlignmentType.LEFT : AlignmentType.CENTER,
                spacing: paragraphSpacing,
            }));
        } catch (e) {
            console.error('Failed to parse base64 for Figure:', e);
        }
    }

    if (caption.position === 'below') docxContent.push(...buildCaptionParagraphs());

    if (note.text) {
        const noteRuns = [
            ...(note.label ? [new TextRun({ text: `${note.label} `, font: profile.font, size: runSize, italics: profile.figure.italicCaptionTitle })] : []),
            ...parseCitationRuns(note.text, tagMap, { font: profile.font, size: runSize }, citationLcid, citationPresentation, sourceTagMap),
        ];
        docxContent.push(new Paragraph({ children: noteRuns, spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
    }

    return docxContent;
}

/**
 * Unique placeholder — pure ASCII so the docx library never XML-encodes it as entities,
 * ensuring docXml.indexOf() always finds it during post-processing.
 */
const TOC_PLACEHOLDER = 'TOC_FIELD_PLACEHOLDER_APA7_UNIQUE';
const TOF_PLACEHOLDER = 'TOF_FIELD_PLACEHOLDER_APA7_UNIQUE';
const TOT_PLACEHOLDER = 'TOT_FIELD_PLACEHOLDER_APA7_UNIQUE';

function buildTcField(entry: string, fieldId: 'F' | 'T'): SimpleField {
    const safeEntry = String(entry ?? '').replace(/"/g, "'");
    return new SimpleField(`TC "${safeEntry}" \\f ${fieldId}`, '');
}

function escapeWordXml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * Set Word's default proofing language from the model-declared BCP-47 value.
 * This is deliberately a direct value transfer: no locale allow-list or
 * language-to-language translation is involved.
 */
function injectWordDefaultLanguage(stylesXml: string, locale: string): string {
    const language = String(locale ?? '').trim();
    if (!language) return stylesXml;
    const languageRun = `<w:lang w:val="${escapeWordXml(language)}"/>`;
    const docDefaultsStart = stylesXml.indexOf('<w:docDefaults>');
    const rPrDefaultStart = docDefaultsStart >= 0
        ? stylesXml.indexOf('<w:rPrDefault>', docDefaultsStart)
        : -1;
    const rPrStart = rPrDefaultStart >= 0
        ? stylesXml.indexOf('<w:rPr>', rPrDefaultStart)
        : -1;
    const rPrEnd = rPrStart >= 0
        ? stylesXml.indexOf('</w:rPr>', rPrStart)
        : -1;

    if (rPrStart >= 0 && rPrEnd >= 0) {
        const properties = stylesXml.slice(rPrStart + '<w:rPr>'.length, rPrEnd)
            .replace(/<w:lang\b[^>]*\/>/g, '');
        return `${stylesXml.slice(0, rPrStart + '<w:rPr>'.length)}${properties}${languageRun}${stylesXml.slice(rPrEnd)}`;
    }

    const defaults = `<w:docDefaults><w:rPrDefault><w:rPr>${languageRun}</w:rPr></w:rPrDefault></w:docDefaults>`;
    return stylesXml.replace(/(<w:styles\b[^>]*>)/, `$1${defaults}`);
}

async function applyWordDocumentLocale(zip: JSZip, locale: string): Promise<void> {
    if (!locale) return;
    const stylesFile = zip.file('word/styles.xml');
    if (!stylesFile) return;
    zip.file('word/styles.xml', injectWordDefaultLanguage(await stylesFile.async('string'), locale));
}

/**
 * Builds the Word TOC field XML wrapped in a w:sdt with docPartGallery="Table of Contents".
 * The SDT is what makes Word show the floating "Actualizar tabla de contenido" button.
 * dirty="true" causes Word to prompt an update on first open.
 */
function buildTocFieldXml({ locale, title, instruction }: { locale: string; title: string; instruction: string }): string {
    const tocTitle = title;
    const displayText = instruction;
    // Style IDs are structural Word identifiers, not translated display text.
    const tocHeadingStyle = 'TOCHeading';
    const toc1Style = 'TOC1';
    const langVal = locale;
    const langRun = langVal
        ? `<w:rPr><w:lang w:val="${escapeWordXml(langVal)}"/></w:rPr>`
        : '<w:rPr/>';
    // w:sdt con docPartGallery: Word muestra el control TOC con botón "Actualizar".
    // sdtEndPr con formato explícito y w:rPr con idioma en sdtPr son necesarios para que
    // Word reconozca el SDT como TOC nativo (replicado del XML que Word genera al insertar TOC).
    return [
        '<w:sdt>',
        '<w:sdtPr>',
        langRun,
        '<w:docPartObj>',
        '<w:docPartGallery w:val="Table of Contents"/>',
        '<w:docPartUnique/>',
        '</w:docPartObj>',
        '</w:sdtPr>',
        `<w:sdtEndPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:sdtEndPr>`,
        '<w:sdtContent>',
        // Título APA 7: centrado, negrita, 12pt TNR — dentro del SDT
        '<w:p>',
        '<w:pPr>',
        `<w:pStyle w:val="${tocHeadingStyle}"/>`,
        '<w:jc w:val="center"/>',
        '<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>',
        '</w:pPr>',
        `<w:r><w:rPr><w:b/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>${escapeWordXml(tocTitle)}</w:t></w:r>`,
        '</w:p>',
        // Campo TOC
        '<w:p>',
        '<w:pPr>',
        `<w:pStyle w:val="${toc1Style}"/>`,
        '<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>',
        '</w:pPr>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:instrText xml:space="preserve"> TOC \\o "1-5" \\h \\z \\u</w:instrText></w:r>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>',
        `<w:r><w:t xml:space="preserve">${escapeWordXml(displayText)}</w:t></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>',
        '</w:p>',
        '</w:sdtContent>',
        '</w:sdt>',
    ].join('');
}

/**
 * Builds the Word caption-list field XML wrapped in a w:sdt. It uses hidden
 * TC fields (F for figures, T for tables), so collection is independent of
 * any visible caption label or document language.
 */
function buildCaptionTocFieldXml({ locale, title, instruction, fieldId }: { locale: string; title: string; instruction: string; fieldId: 'F' | 'T' }): string {
    const tcFieldId = fieldId;
    const displayText = instruction;
    const tocHeadingStyle = 'TOCHeading';
    const toc1Style = 'TOC1';
    const langVal = locale;
    const langRun = langVal
        ? `<w:rPr><w:lang w:val="${escapeWordXml(langVal)}"/></w:rPr>`
        : '<w:rPr/>';
    return [
        '<w:sdt>',
        '<w:sdtPr>',
        langRun,
        '<w:docPartObj>',
        '<w:docPartGallery w:val="Table of Contents"/>',
        '<w:docPartUnique/>',
        '</w:docPartObj>',
        '</w:sdtPr>',
        `<w:sdtEndPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:sdtEndPr>`,
        '<w:sdtContent>',
        '<w:p>',
        '<w:pPr>',
        `<w:pStyle w:val="${tocHeadingStyle}"/>`,
        '<w:jc w:val="center"/>',
        '<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>',
        '</w:pPr>',
        `<w:r><w:rPr><w:b/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>${escapeWordXml(title)}</w:t></w:r>`,
        '</w:p>',
        '<w:p>',
        '<w:pPr>',
        `<w:pStyle w:val="${toc1Style}"/>`,
        '<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>',
        '</w:pPr>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>',
        `<w:r><w:rPr><w:noProof/></w:rPr><w:instrText xml:space="preserve"> TOC \\f ${tcFieldId} \\h \\z </w:instrText></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>',
        `<w:r><w:t xml:space="preserve">${escapeWordXml(displayText)}</w:t></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>',
        '</w:p>',
        '</w:sdtContent>',
        '</w:sdt>',
    ].join('');
}

function buildTofFieldXml(args: { locale: string; title: string; instruction: string }): string {
    return buildCaptionTocFieldXml({ ...args, fieldId: 'F' });
}

function buildTotFieldXml(args: { locale: string; title: string; instruction: string }): string {
    return buildCaptionTocFieldXml({ ...args, fieldId: 'T' });
}

/**
 * Replaces a placeholder paragraph in document.xml with OMML XML.
 * Uses positional search (not regex) to avoid cross-paragraph greedy matching.
 * Finds the <w:p> that directly contains the placeholder text and replaces it.
 */
function replacePlaceholderParagraph(docXml: string, placeholder: string, replacement: string): string {
    const placeholderIdx = docXml.indexOf(placeholder);
    if (placeholderIdx === -1) return docXml;

    // Walk backward from placeholder to find the opening <w:p> (or <w:p>)
    let start = placeholderIdx;
    while (start > 0) {
        start--;
        if (docXml[start] === '<') {
            if (docXml.startsWith('w:p>', start + 1) || docXml.startsWith('w:p ', start + 1)) {
                break;
            }
        }
    }

    // Walk forward from placeholder to find the closing </w:p>
    const closeTag = '</w:p>';
    const closeIdx = docXml.indexOf(closeTag, placeholderIdx);
    if (closeIdx === -1) return docXml;

    return docXml.slice(0, start) + replacement + docXml.slice(closeIdx + closeTag.length);
}

function injectIeeeTwoColumnSections(docXml: string): string {
    // The one-column title section must use the same page as the rest of the document.
    const pageSize = docXml.match(/<w:pgSz [^>]*\/>/g)?.at(-1) ?? '<w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/>';
    const pageMargins = docXml.match(/<w:pgMar [^>]*\/>/g)?.at(-1) ?? '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>';
    const headingMatch = docXml.match(/<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Heading1"\s*\/>(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/);
    let nextXml = docXml;
    if (headingMatch?.index && headingMatch.index > 0 && !nextXml.includes('<w:cols w:num="1"/>')) {
        const oneColumnSectionBreak = [
            '<w:p>',
            '<w:pPr>',
            '<w:sectPr>',
            '<w:type w:val="continuous"/>',
            pageSize,
            pageMargins,
            '<w:cols w:num="1"/>',
            '</w:sectPr>',
            '</w:pPr>',
            '</w:p>',
        ].join('');
        nextXml = nextXml.slice(0, headingMatch.index) + oneColumnSectionBreak + nextXml.slice(headingMatch.index);
    }

    const finalSectPrStart = nextXml.lastIndexOf('<w:sectPr');
    if (finalSectPrStart === -1) return nextXml;

    const finalSectPrOpenEnd = nextXml.indexOf('>', finalSectPrStart);
    const finalSectPrClose = nextXml.indexOf('</w:sectPr>', finalSectPrOpenEnd);
    if (finalSectPrOpenEnd === -1 || finalSectPrClose === -1) return nextXml;

    const finalSectPr = nextXml.slice(finalSectPrStart, finalSectPrClose);
    if (finalSectPr.includes('<w:cols')) return nextXml;

    return nextXml.slice(0, finalSectPrOpenEnd + 1)
        + '<w:cols w:num="2" w:space="360"/>'
        + nextXml.slice(finalSectPrOpenEnd + 1);
}

function getIeeeReferenceNumberForExport(block: any): number {
    const text = resolveReferencePresentationText(block);
    const textMatch = text.match(/^\s*\[(\d+)\]\s*/);
    const textNumber = textMatch ? Number(textMatch[1]) : NaN;
    const metadataNumber = Number(block?.metadata?.ieeeNumber);
    const value = Number.isFinite(textNumber) && textNumber > 0 ? textNumber : metadataNumber;
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : Number.MAX_SAFE_INTEGER;
}

/** Decodes the HeaderImage block into the buffer/type pair `ImageRun` needs; undefined when it is not a usable image. */
function decodeHeaderLogo(headerImageBlock: any): { data: Buffer; type: 'png' | 'jpg' | 'gif' | 'bmp' } | undefined {
    const source = headerImageBlock?.metadata?.src;
    if (typeof source !== 'string' || !source || source.startsWith('__')) return undefined;
    try {
        const mime = source.match(/^data:(image\/[^;]+);base64,/)?.[1] ?? 'image/png';
        const typeMap: Record<string, 'png' | 'jpg' | 'gif' | 'bmp'> = {
            'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'png',
        };
        const data = Buffer.from(source.includes(',') ? source.split(',')[1] : source, 'base64');
        return data.length > 0 ? { data, type: typeMap[mime] ?? 'png' } : undefined;
    } catch {
        return undefined;
    }
}

export async function generateDocxBuffer(
    blocks: any[],
    docComments?: Array<{ text: string; blockIndices: number[]; selection: string; author?: string; date?: string }>,
    options: { citationStyle?: CitationStyle; documentFormat?: DocumentFormat; apaPaperType?: ApaPaperType } = {},
): Promise<Buffer> {
    // The format owns structure and layout; the SRS cites with APA 7.
    const documentFormat = normalizeDocumentFormat(options.documentFormat, options.citationStyle);
    const isSrs = isSrsFormat(documentFormat);
    const citationStyle = isSrs ? 'apa7' : normalizeCitationStyle(options.citationStyle);
    blocks = Array.isArray(blocks) ? blocks : [];
    const titlePageBlock = blocks.find((b: any) => b.type === 'TitlePage');
    const declaredPaperType = titlePageBlock?.metadata?.paperType;
    const apaPaperType = declaredPaperType === 'student' || declaredPaperType === 'professional'
        ? declaredPaperType
        : normalizeApaPaperType(options.apaPaperType);
    // Export is a renderer, not an implicit editor.  Format-specific tools and
    // validation can suggest or apply corrections when the model chooses them,
    // while Word preserves the exact semantic block order sent by the canvas.
    const presentationContext = resolveDocumentPresentation(blocks);
    const docxProfile = resolveDocxFormatProfile(documentFormat, citationStyle, presentationContext);
    const isIeee = docxProfile.isIeee;
    const isProfessionalApa = !isSrs && citationStyle === 'apa7' && apaPaperType === 'professional';
    const baseFont = docxProfile.font;
    const bodyRunSize = docxProfile.bodyRunSize;
    const bodySpacing = docxProfile.bodySpacing;
    // Heading numbers are computed once over the original block order.
    const srsStructure = isSrs ? computeSrsStructure(blocks) : null;
    const wordCitationLcid = resolveWordCitationLcid(presentationContext);
    const wordDocumentLocale = resolveWordDocumentLocale(presentationContext);
    const titlePageAuthorNote = isProfessionalApa
        ? renderTitlePageValue(
            titlePageBlock?.metadata?.authorNote
            ?? titlePageBlock?.metadata?.author_note
            ?? titlePageBlock?.metadata?.note
        )
        : '';
    const authorNoteLabel = String(
        titlePageBlock?.metadata?.authorNoteLabel
        ?? titlePageBlock?.metadata?.author_note_label
        ?? resolvePresentationLabel(titlePageBlock, presentationContext, 'authorNote'),
    ).trim();
    const runningHead = isProfessionalApa
        ? (typeof titlePageBlock?.metadata?.runningHead === 'string'
            ? titlePageBlock.metadata.runningHead
            : '')
        : '';
    let tableCount = 0;
    let srsCaptionedTableCount = 0;
    let figureCount = 0;
    let appendixCount = 0;
    // Equation blocks: collected during block rendering for OMML post-processing
    const equationBlocks: Array<{ index: number; latex: string; number?: number | null; omml?: string }> = [];

    // Reference semantics may be expressed through an explicit model-selected
    // role, not only through the legacy literal block type.
    const referenceBlocks = blocks.filter(isReferenceSemanticBlock);
    log(`[docxGenerator] Total blocks: ${blocks.length}, Reference blocks: ${referenceBlocks.length}`);
    if (referenceBlocks.length > 0) {
        log('[docxGenerator] First ref block:', JSON.stringify(referenceBlocks[0]).slice(0, 200));
    }

    const referenceBlocksForExport = citationStyle === 'ieee'
        && (presentationContext.numbering.reference === 'auto' || presentationContext.numbering.references === 'auto')
        ? [...referenceBlocks].sort((a, b) => getIeeeReferenceNumberForExport(a) - getIeeeReferenceNumberForExport(b))
        : referenceBlocks;

    const normalizedReferences = referenceBlocksForExport
        .filter((b: any) => b.metadata || b.text)
        .map((b: any) => resolveReferenceMetadata(b))
        .map((ref: ReferenceMetadata) => ({ ...ref, type: normalizeSourceType(ref), year: normalizeYear(ref.year) }));

    const shouldAlphabetizeReferenceSources = citationStyle === 'apa7'
        && (presentationContext.numbering.referenceOrder === 'alphabetical'
            || presentationContext.numbering.references === 'alphabetical');
    const references = shouldAlphabetizeReferenceSources
        ? [...normalizedReferences].sort((a, b) => getReferenceSortKey(a).localeCompare(getReferenceSortKey(b)))
        : [...normalizedReferences];

    // APA 7: mismo autor + mismo año → añadir sufijos (2023a, 2023b, …)
    const refsWithSuffixes = (() => {
        const autoSuffixes = presentationContext.numbering.referenceYearSuffix === 'auto'
            || presentationContext.numbering.referenceSuffix === 'auto';
        if (citationStyle !== 'apa7' || !autoSuffixes) return references.map(ref => ({ ...ref }));
        const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';
        const groups = new Map<string, number[]>();
        references.forEach((ref, i) => {
            const key = `${(ref.author ?? '').toLocaleLowerCase()}|${ref.year ?? ''}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(i);
        });
        const result = references.map(ref => ({ ...ref }));
        groups.forEach((indices) => {
            if (indices.length < 2) return;
            indices.forEach((refIndex, letterIndex) => {
                const suffix = ALPHABET[letterIndex] ?? String(letterIndex + 1);
                const isNoDate = /^(?:s\.?f\.?|n\.?d\.?)$/i.test(String(result[refIndex].year ?? '').trim());
                const sep = isNoDate ? '-' : '';
                result[refIndex] = { ...result[refIndex], year: `${result[refIndex].year ?? ''}${sep}${suffix}` };
            });
        });
        return result;
    })();

    // Extraer bloque HeaderImage (no va al cuerpo del documento)
    const headerImageBlock = blocks.find((b: any) => b.type === 'HeaderImage');
    const headerImageAlternativeText = resolveImageAlternativeText(headerImageBlock);
    const documentBlocks = blocks
        .map((block: any, index: number) => ({ ...block, __originalIndex: index }))
        .filter((block: any) => block.type !== 'HeaderImage');
    // Bullet / number / nesting of every list item, computed once for the whole document.
    const listMarkers = resolveListMarkers(documentBlocks);

    // Build comment structures for Word export
    // Map: original block index → list of comment IDs (0-based sequential for Word)
    const blockIndexToCommentNums = new Map<number, number[]>();
    const wordCommentDefs: Array<{ id: number; text: string; author: string; date: Date }> = [];
    if (docComments && docComments.length > 0) {
        let commentNum = 0;
        for (const c of docComments) {
            const ids: number[] = [];
            for (const _bi of c.blockIndices) {
                ids.push(commentNum);
                wordCommentDefs.push({
                    id: commentNum,
                    text: c.text,
                    author: c.author ?? 'IA',
                    date: c.date ? new Date(c.date) : new Date(),
                });
                commentNum++;
            }
            for (const bi of c.blockIndices) {
                if (!blockIndexToCommentNums.has(bi)) blockIndexToCommentNums.set(bi, []);
            }
            for (let k = 0; k < c.blockIndices.length; k++) {
                blockIndexToCommentNums.get(c.blockIndices[k])!.push(ids[k]);
            }
        }
    }

    log(`[docxGenerator] References for XML injection: ${references.length}`);
    if (normalizedReferences.length > 0) {
        log('[docxGenerator] First normalized input ref:', JSON.stringify(normalizedReferences[0]).slice(0, 200));
    }
    if (references.length > 0) {
        log('[docxGenerator] First alphabetical ref:', JSON.stringify(references[0]).slice(0, 200));
    }

    // Build citations from both model-declared source IDs (language-neutral)
    // and the legacy author/year aliases retained for imported old documents.
    // Uses refsWithSuffixes so same-author/same-year entries resolve correctly.
    const tagMap = new Map<string, string>();
    const sourceTagMap = new Map<string, string>();
    refsWithSuffixes.forEach((ref, i) => {
        const tag = `Ref${i + 1}`;
        const sourceId = typeof ref.sourceId === 'string' ? ref.sourceId.trim() : '';
        if (sourceId && !sourceTagMap.has(sourceId)) sourceTagMap.set(sourceId, tag);
        const year = String(ref.year ?? '');
        // Normalize the year key: remove spaces and dots, convert hyphen-suffix to bare suffix
        // So 's.f.' → 'sf', 's.f.-a' → 'sfa', 'n.d.-b' → 'ndb', '2023a' → '2023a'
        const normYear = year.toLowerCase().replace(/[\s.]/g, '').replace(/-([a-z])$/, '$1');
        const altNormYear = normYear.startsWith('sf') ? normYear.replace(/^sf/, 'nd') : normYear.startsWith('nd') ? normYear.replace(/^nd/, 'sf') : null;
        
        // Register bare base (e.g. '2024' from '2024, 9 de marzo', or 'sf' from 'sfa')
        const baseNormMatch = normYear.match(/^(?:sf|nd|[0-9]{4})/);
        const baseNormYear = baseNormMatch ? baseNormMatch[0] : null;
        const suffixMatch = normYear.match(/[a-z]$/);
        const suffix = suffixMatch ? suffixMatch[0] : '';
        const baseWithSuffix = baseNormYear ? `${baseNormYear}${suffix}` : null;

        getReferenceCitationAliases(ref).forEach(alias => {
            const normalizedAlias = normalizeCitationKey(alias);
            if (!normalizedAlias) return;
            
            // 1. Literal normalized full year: 'el meridiano_2024,9demarzo'
            tagMap.set(`${normalizedAlias}_${normYear}`, tag);
            
            // 2. Base year: 'el meridiano_2024' (critical for correct Word detection)
            if (baseWithSuffix && baseWithSuffix !== normYear) {
                tagMap.set(`${normalizedAlias}_${baseWithSuffix}`, tag);
            }
            if (baseNormYear && baseNormYear !== normYear && baseNormYear !== baseWithSuffix) {
                tagMap.set(`${normalizedAlias}_${baseNormYear}`, tag);
            }

            if (altNormYear) tagMap.set(`${normalizedAlias}_${altNormYear}`, tag);
            
            // Register with the literal year string too (for direct matching)
            tagMap.set(`${normalizedAlias}_${year}`, tag);
            // Fallback without year entirely
            if (!tagMap.has(normalizedAlias)) tagMap.set(normalizedAlias, tag);
        });
    });

    const APA_HEADING_SPACING = bodySpacing;
    const IEEE_HEADING1_SPACING = { ...bodySpacing, before: 160, after: 80 };
    const IEEE_SUBHEADING_SPACING = { ...bodySpacing, before: 120, after: 60 };
    /** First-line indent of IEEE body text and run-in subsections (0.2 in). */
    const IEEE_INDENT_TWIPS = 288;
    const APA_HEADING_RUN = { font: baseFont, size: bodyRunSize, color: '000000' };

    // Pre-resolve figure blocks (async) before building the Document synchronously
    const resolvedFigureBlocks = new Map<number, any[]>();
    for (let i = 0; i < documentBlocks.length; i++) {
        const b = documentBlocks[i];
        if (b.type === 'Figure') {
            figureCount++;
            resolvedFigureBlocks.set(i, await buildFigureBlock(b, figureCount, tagMap, sourceTagMap, presentationContext, docxProfile));
        }
    }
    figureCount = 0; // reset for the flatMap pass below

    // IEEE 830 (SRS): page, styles, heading numbering and header/footer bands of the template.
    const srsDocxConfig = isSrs ? (() => {
        const headerPresentation = presentationContext.header;
        const footerPresentation = presentationContext.footer;
        const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
        const logo = decodeHeaderLogo(headerImageBlock);
        const headerFooter = buildSrsHeadersFooters({
            profile: docxProfile,
            hasCover: Boolean(titlePageBlock),
            logo: logo ? {
                ...logo,
                ...(headerImageAlternativeText.name || headerImageAlternativeText.description || headerImageAlternativeText.title
                    ? { altText: {
                        name: headerImageAlternativeText.name,
                        ...(headerImageAlternativeText.description ? { description: headerImageAlternativeText.description } : {}),
                        ...(headerImageAlternativeText.title ? { title: headerImageAlternativeText.title } : {}),
                    } }
                    : {}),
            } : undefined,
            title: text(headerPresentation.title),
            revisionLabel: text(headerPresentation.revisionLabel),
            revision: text(titlePageBlock?.metadata?.revision),
            pageLabel: text(headerPresentation.pageLabel),
            footerText: text(footerPresentation.text),
        });
        return {
            styles: buildSrsStyles(docxProfile),
            numbering: buildSrsNumbering(),
            properties: buildSrsPageProperties(Boolean(titlePageBlock)),
            headers: headerFooter.headers,
            footers: headerFooter.footers,
        };
    })() : null;

    const doc = new Document({
        ...(srsDocxConfig
            // The template's own numbering plus the definitions of the numbered / nested lists of the document.
            ? { numbering: { config: [...srsDocxConfig.numbering.config, ...(buildListNumberingConfig(listMarkers, baseFont, bodyRunSize)?.config ?? [])] } }
            : (() => {
                const numbering = buildListNumberingConfig(listMarkers, baseFont, bodyRunSize);
                return numbering ? { numbering } : {};
            })()),
        ...(wordCommentDefs.length > 0 ? {
            comments: {
                children: wordCommentDefs.map(cd => ({
                    id: cd.id,
                    author: cd.author,
                    date: cd.date,
                    children: [new Paragraph({ children: [new TextRun({ text: cd.text, font: baseFont, size: 24 })] })],
                })),
            },
        } : {}),
        styles: srsDocxConfig ? srsDocxConfig.styles : {
            default: {
                // Estilo Normal del documento: 12pt TNR para todos los runs sin formato explícito,
                // incluidos los campos CITATION (SimpleField) que no aceptan runProps propios.
                document: {
                    run: { font: baseFont, size: bodyRunSize, color: '000000' },
                    paragraph: { spacing: bodySpacing },
                },
                // APA: bold headings (centered / left / bold italic). IEEE conference template: section
                // headings centered in small caps, subsections in italics, never bold.
                heading1: {
                    run: isIeee ? { ...APA_HEADING_RUN, smallCaps: true } : { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: isIeee ? IEEE_HEADING1_SPACING : APA_HEADING_SPACING, alignment: AlignmentType.CENTER },
                },
                heading2: {
                    run: isIeee ? { ...APA_HEADING_RUN, italics: true } : { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: isIeee ? IEEE_SUBHEADING_SPACING : APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading3: {
                    run: isIeee ? { ...APA_HEADING_RUN, italics: true } : { ...APA_HEADING_RUN, bold: true, italics: true },
                    paragraph: { spacing: isIeee ? IEEE_SUBHEADING_SPACING : APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading4: {
                    run: isIeee ? { ...APA_HEADING_RUN, italics: true } : { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading5: {
                    run: isIeee ? { ...APA_HEADING_RUN, italics: true } : { ...APA_HEADING_RUN, bold: true, italics: true },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                hyperlink: {
                    run: { color: '0563C1', underline: { type: 'single' as const } },
                },
            },
            // Estilo "Bibliography" requerido por Word para reconocer la lista de referencias
            // con el botón "Actualizar citas y bibliografía". El ID debe ser exactamente "Bibliography".
            paragraphStyles: [
                {
                    id: 'Bibliography',
                    name: 'Bibliography',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { ...APA_HEADING_RUN },
                    paragraph: {
                        spacing: bodySpacing,
                        indent: { left: 720, hanging: 720 },
                    },
                },
                // Estilo "Caption" requerido por Word para generar tabla de figuras/tablas.
                // El ID debe ser exactamente "Caption" (caso sensible).
                {
                    id: 'Caption',
                    name: 'Caption',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: baseFont, size: 24 },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        alignment: AlignmentType.LEFT,
                    },
                },
                // Built-in Word TOC style aliases are structural identifiers;
                // they do not determine any visible localized text.
                // Word busca por styleId; definir ambos garantiza compatibilidad con cualquier instalación.
                ...(['TOC1', 'TDC1'] as const).map((id, i) => ({
                    id,
                    name: i === 0 ? 'toc 1' : 'TDC1',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: baseFont, size: 24 },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        tabStops: [{ type: TabStopType.RIGHT, leader: 'dot' as any, position: 9350 }],
                    },
                })),
                ...(['TOC2', 'TDC2'] as const).map((id, i) => ({
                    id,
                    name: i === 0 ? 'toc 2' : 'TDC2',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: baseFont, size: 24 },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        indent: { left: 360 },
                        tabStops: [{ type: TabStopType.RIGHT, leader: 'dot' as any, position: 9350 }],
                    },
                })),
                ...(['TOC3', 'TDC3'] as const).map((id, i) => ({
                    id,
                    name: i === 0 ? 'toc 3' : 'TDC3',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: baseFont, size: 24 },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        indent: { left: 720 },
                        tabStops: [{ type: TabStopType.RIGHT, leader: 'dot' as any, position: 9350 }],
                    },
                })),
                // Estilo de encabezado TOC: TOCHeading (inglés) y TtuloTDC (español)
                ...(['TOCHeading', 'TtuloTDC'] as const).map((id, i) => ({
                    id,
                    name: i === 0 ? 'TOC Heading' : 'Ttulo TDC',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: baseFont, size: 24, bold: true },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        alignment: AlignmentType.CENTER,
                    },
                })),
            ],
        },
        sections: [{
            headers: srsDocxConfig ? srsDocxConfig.headers : (() => {
                const excludeFirstPage = headerImageBlock?.metadata?.excludeFirstPage === true;

                // Word Web can wrap a tabbed page number under an inline header image.
                // A borderless 2-cell table keeps the logo/text left and page number right.
                const buildHeader = (includeImage: boolean): Table => {
                    const leftChildren: any[] = [];

                    if (includeImage && headerImageBlock?.metadata?.src) {
                        try {
                            const srcStr: string = headerImageBlock.metadata.src;
                            const mimeMatch = srcStr.match(/^data:(image\/[^;]+);base64,/);
                            const mime = mimeMatch ? mimeMatch[1] : 'image/png';
                            const typeMap: Record<string, 'png' | 'jpg' | 'gif' | 'bmp'> = {
                                'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
                                'image/bmp': 'bmp', 'image/webp': 'png',
                            };
                            const imgType = typeMap[mime] ?? 'png';
                            const base64Data = srcStr.includes(',') ? srcStr.split(',')[1] : srcStr;
                            const imgBuffer = Buffer.from(base64Data, 'base64');
                            const dims = getImageDimensions(imgBuffer);
                            const targetH = 46; // 46px ≈ 0.48in at 96 DPI
                            const imgH = targetH;
                            const imgW = dims ? Math.round(targetH * (dims.width / dims.height)) : Math.round(targetH * 2);
                            const imageRunOptions: any = {
                                data: imgBuffer,
                                transformation: { width: imgW, height: imgH },
                                type: imgType,
                            };
                            if (
                                headerImageAlternativeText.name
                                || headerImageAlternativeText.description
                                || headerImageAlternativeText.title
                            ) {
                                imageRunOptions.altText = {
                                    name: headerImageAlternativeText.name,
                                    ...(headerImageAlternativeText.description ? { description: headerImageAlternativeText.description } : {}),
                                    ...(headerImageAlternativeText.title ? { title: headerImageAlternativeText.title } : {}),
                                };
                            }
                            leftChildren.push(new ImageRun(imageRunOptions));
                        } catch (e) {
                            console.error('[docxGenerator] Failed to build header image:', e);
                        }
                    }

                    // APA 7 §2.8: professional papers include running head (ALL CAPS, flush left)
                    if (runningHead) {
                        if (leftChildren.length > 0) {
                            leftChildren.push(new TextRun({ text: ' ', font: baseFont, size: 24 }));
                        }
                        leftChildren.push(new TextRun({ text: runningHead, font: baseFont, size: 24 }));
                    }

                    return new Table({
                        width: { size: 9360, type: WidthType.DXA },
                        borders: {
                            top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                            bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                            left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                            right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                            insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                            insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                        },
                        rows: [
                            new TableRow({
                                children: [
                                    new TableCell({
                                        width: { size: 7560, type: WidthType.DXA },
                                        verticalAlign: VerticalAlign.CENTER,
                                        margins: { top: 0, bottom: 0, left: 0, right: 0 },
                                        borders: {
                                            top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                        },
                                        children: [
                                            new Paragraph({
                                                spacing: { before: 0, after: 0 },
                                                children: leftChildren,
                                            }),
                                        ],
                                    }),
                                    new TableCell({
                                        width: { size: 1800, type: WidthType.DXA },
                                        verticalAlign: VerticalAlign.CENTER,
                                        margins: { top: 0, bottom: 0, left: 0, right: 0 },
                                        borders: {
                                            top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                            right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                                        },
                                        children: [
                                            new Paragraph({
                                                alignment: AlignmentType.RIGHT,
                                                spacing: { before: 0, after: 0 },
                                                children: [
                                                    new TextRun({
                                                        children: [PageNumber.CURRENT],
                                                        font: baseFont,
                                                        size: 24,
                                                    }),
                                                ],
                                            }),
                                        ],
                                    }),
                                ],
                            }),
                        ],
                    });
                };

                const headers: Record<string, Header> = {
                    default: new Header({ children: [buildHeader(true)] }),
                };

                if (excludeFirstPage) {
                    headers.first = new Header({ children: [buildHeader(false)] });
                }

                return headers;
            })(),
            ...(srsDocxConfig?.footers
                ? { footers: srsDocxConfig.footers }
                // APA / IEEE: a footer exists only when the document declares its text (documentPresentation.footer.text).
                : typeof presentationContext.footer.text === 'string' && presentationContext.footer.text.trim()
                    ? {
                        footers: {
                            default: new Footer({
                                children: [new Paragraph({
                                    alignment: AlignmentType.CENTER,
                                    spacing: { before: 0, after: 0 },
                                    children: parseMarkdownLiteralRuns(presentationContext.footer.text.trim(), { font: baseFont, size: bodyRunSize, color: '000000' }),
                                })],
                            }),
                        },
                    }
                    : {}),
            properties: srsDocxConfig ? srsDocxConfig.properties : (() => {
                // Page setup declared in the document wins; otherwise the format's own, the page the Canvas
                // shows: Letter with 1 in margins (APA) or the IEEE template margins (the docx library would default to A4).
                const declaredPage = toDocxPageProperties(resolvePageLayoutOverride(presentationContext.layout, presentationContext.word));
                const formatMarginPx = getDocumentFormatProfile(documentFormat).page.marginPx;
                const pxToTwips = (px: number) => Math.round(px * 15);
                return {
                    titlePage: headerImageBlock?.metadata?.excludeFirstPage === true,
                    page: {
                        size: LETTER_DOCX_PAGE_SIZE,
                        margin: isIeee
                            ? { top: pxToTwips(formatMarginPx.top), right: pxToTwips(formatMarginPx.right), bottom: pxToTwips(formatMarginPx.bottom), left: pxToTwips(formatMarginPx.left) }
                            : { top: DEFAULT_PAGE_MARGIN_TWIPS, right: DEFAULT_PAGE_MARGIN_TWIPS, bottom: DEFAULT_PAGE_MARGIN_TWIPS, left: DEFAULT_PAGE_MARGIN_TWIPS },
                        ...(declaredPage.margin ? { margin: declaredPage.margin } : {}),
                        ...(declaredPage.size ? { size: declaredPage.size } : {}),
                    },
                };
            })(),
            children: documentBlocks.flatMap((block: any, index: number) => {
                // A block type is an explicit semantic decision.  Do not turn
                // paragraph punctuation into a table behind the model's back.
                const effectiveBlock = block;

                // Preserve an explicit, model-selected page boundary.  This is
                // intentionally separate from format-specific page breaks so the
                // canvas and Word represent the same semantic block sequence.
                if (effectiveBlock.type === 'PageBreak') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const previousBlockAlreadyStartedANewPage = !previousBlock
                        || ['PageBreak', 'TitlePage', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    if (previousBlockAlreadyStartedANewPage) return [];
                    return [new Paragraph({ children: [new PageBreak()], spacing: bodySpacing })];
                }

                // --- Special Handling for Title Page ---
                if (effectiveBlock.type === 'TitlePage') {
                    const m = effectiveBlock.metadata || {};
                    if (isSrs) {
                        return buildSrsTitlePageParagraphs({
                            profile: docxProfile,
                            title: renderTitlePageValue(m.title) || '',
                            projectLabel: typeof m.projectLabel === 'string' ? m.projectLabel.trim() : '',
                            project: renderTitlePageValue(m.project),
                            revisionLabel: typeof m.revisionLabel === 'string' ? m.revisionLabel.trim() : '',
                            revision: renderTitlePageValue(m.revision),
                            extraLines: [m.organization, m.author ?? m.authors, m.date ?? m.fecha].map(renderTitlePageValue).filter(Boolean),
                        });
                    }
                    if (isIeee) {
                        // IEEE: title (24 pt) and byline open the first page; the abstract follows on the same page.
                        return [
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.title) || '', { size: 48, spacing: { ...bodySpacing, after: 240 } }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.author ?? m.authors) || '', { size: bodyRunSize, spacing: bodySpacing }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || '', { size: bodyRunSize, spacing: { ...bodySpacing, after: 240 } }),
                        ];
                    }
                    if (isProfessionalApa) {
                        return [
                            // APA 7: the professional title page contains title, byline,
                            // affiliation and (when supplied) the author note, not the
                            // student-only course/instructor/date fields.
                            new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                            new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                            new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.title) || '', { bold: true }),
                            new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.author ?? m.authors) || ''),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || ''),
                            ...(titlePageAuthorNote
                                ? [new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }), ...buildAuthorNoteTitlePageParagraphs(titlePageAuthorNote, authorNoteLabel, bodySpacing)]
                                : []),
                            new Paragraph({ children: [new PageBreak()], spacing: bodySpacing }),
                        ];
                    }
                    return [
                        // APA 7 says Title should be 3-4 lines down from the top.
                        // Each empty paragraph is 1 line.
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),

                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.title) || '', { bold: true }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }), // extra blank line under title

                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.author ?? m.authors) || ''),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.course ?? m.subject ?? m.class) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.instructor ?? m.teacher ?? m.professor ?? m.tutor) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.date ?? m.fecha) || "", { pageBreakAfterLast: true })
                    ];
                }

                if (effectiveBlock.type === 'Table') {
                    tableCount++;
                    if (isSrs && hasDeclaredCaption(effectiveBlock)) srsCaptionedTableCount++;
                    return isSrs
                        ? buildSrsTableBlock(effectiveBlock, srsCaptionedTableCount, tagMap, sourceTagMap, presentationContext, docxProfile)
                        : buildTableBlock(effectiveBlock, tableCount, tagMap, sourceTagMap, presentationContext, docxProfile);
                }

                if (effectiveBlock.type === 'Appendix') {
                    appendixCount++;
                    const m = effectiveBlock.metadata || {};
                    const appendix = resolveAppendixPresentation(effectiveBlock, presentationContext, appendixCount);
                    const citationPresentation = resolveCitationPresentation(effectiveBlock);
                    const appendixBody = String(effectiveBlock.text ?? m.content ?? '').trim();
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    // APA starts each appendix on a new page; an IEEE appendix is an ordinary section.
                    const needsPageBreak = !isIeee && Boolean(previousBlock && previousBlock.type !== 'PageBreak');

                    if (isSrs) {
                        const appendixIndent = { left: getSrsBodyIndentTwips(srsStructure?.depths[effectiveBlock.__originalIndex] ?? 0) };
                        const appendixHeading = [appendix.text, appendix.title].filter(Boolean).join(' ');
                        return [
                            ...(appendixHeading ? [new Paragraph({
                                children: [new TextRun({ text: appendixHeading, font: baseFont, size: bodyRunSize, bold: true })],
                                spacing: { before: 240, after: 60, line: 240, lineRule: 'auto' },
                                indent: appendixIndent,
                                keepNext: true,
                            })] : []),
                            ...(appendixBody ? [new Paragraph({
                                children: parseMarkdownAndCitationRuns(appendixBody, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap),
                                alignment: AlignmentType.LEFT,
                                indent: appendixIndent,
                                spacing: bodySpacing,
                            })] : []),
                        ];
                    }

                    return [
                        ...(needsPageBreak ? [new Paragraph({ children: [new PageBreak()], spacing: bodySpacing })] : []),
                        ...(appendix.text ? [new Paragraph({
                            children: [new TextRun({ text: appendix.text, font: baseFont, size: bodyRunSize, bold: true })],
                            alignment: AlignmentType.CENTER,
                            spacing: bodySpacing,
                        })] : []),
                        ...(appendix.title ? [new Paragraph({
                            children: [new TextRun({ text: appendix.title, font: baseFont, size: bodyRunSize, bold: true })],
                            alignment: AlignmentType.CENTER,
                            spacing: bodySpacing,
                        })] : []),
                        ...(appendixBody ? [new Paragraph({
                            children: parseMarkdownAndCitationRuns(appendixBody, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap),
                            alignment: AlignmentType.LEFT,
                            indent: { firstLine: 720 },
                            spacing: bodySpacing,
                        })] : []),
                    ];
                }

                if (effectiveBlock.type === 'Figure') {
                    figureCount++;
                    return resolvedFigureBlocks.get(index) ?? [];
                }

                if (effectiveBlock.type === 'TableOfFigures') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['PageBreak', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        new Paragraph({
                            children: [new TextRun({ text: TOF_PLACEHOLDER, font: baseFont, size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                if (effectiveBlock.type === 'TableOfTables') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['PageBreak', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        new Paragraph({
                            children: [new TextRun({ text: TOT_PLACEHOLDER, font: baseFont, size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                if (effectiveBlock.type === 'TableOfContents') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['PageBreak', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        // APA 7: la tabla de contenido ocupa su propia página
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        // Placeholder: será reemplazado por el w:sdt completo (título + campo TOC) vía JSZip.
                        // El título va DENTRO del SDT para que Word lo detecte como parte del control.
                        new Paragraph({
                            children: [new TextRun({ text: TOC_PLACEHOLDER, font: baseFont, size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        // Salto de página al final para que el contenido del cuerpo empiece en página nueva
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                const isReference = isReferenceSemanticBlock(effectiveBlock);
                const isModelDefinedBlock = !BUILT_IN_DOCX_BLOCK_TYPES.has(effectiveBlock.type) && !isReference;
                const referenceMeta: ReferenceMetadata | null = isReference
                    ? resolveReferenceMetadata(effectiveBlock)
                    : null;
                const originalReferenceText = isReference
                    ? resolveReferencePresentationText(effectiveBlock)
                    : '';
                const rawText = isReference
                    ? originalReferenceText
                    : isModelDefinedBlock
                        ? serializeModelDefinedBlock(effectiveBlock)
                        : effectiveBlock.text || '';

                // Para referencias: insertar zero-width spaces en URLs largas para que
                // Word pueda hacer line-break y no se salgan del margen de la página.
                // Para headings: limpiar marcadores markdown redundantes (**) que pueden
                // quedar al importar desde Word cuando el texto tenía formato bold explícito.
                const HEADING_TYPES_SET = new Set(['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'ReferenceHeading']);
                // (URLs get their zero-width break opportunities when the inline link is rendered.)
                const text = isReference
                    ? rawText
                    : HEADING_TYPES_SET.has(effectiveBlock.type)
                        ? rawText.replace(/\*\*/g, '').replace(/(?<!\*)\*(?!\*)/g, '').trim()
                        : rawText;

                // Base text format
                const isHeadingType = ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'ReferenceHeading'].includes(effectiveBlock.type);
                const isBold = !isIeee && isHeadingType;
                const isItalic = isIeee
                    ? ['Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(effectiveBlock.type)
                    : ['Heading3', 'Heading5'].includes(effectiveBlock.type);
                const isSmallCaps = isIeee && ['Title', 'Heading1', 'ReferenceHeading'].includes(effectiveBlock.type);
                // IEEE sets its reference list in 8 pt.
                const runSize = isIeee && isReference ? 16 : bodyRunSize;
                const baseRunProps = { font: baseFont, size: runSize, bold: isBold, italics: isItalic, ...(isSmallCaps ? { smallCaps: true } : {}), color: '000000' };
                const citationPresentation = resolveCitationPresentation(effectiveBlock);
                const inlineHeadingPresentation = resolveInlineHeadingPresentation(effectiveBlock);

                // Citation-looking prose remains literal unless the model declared
                // the exact span and source identity in presentation.citations.
                const NO_CITATIONS_TYPES = new Set(['Reference', 'TitlePage', 'Title', 'Heading1', 'Heading2', 'Heading3', 'ReferenceHeading', 'Figure', 'Table', 'Equation']);
                const hasCitations = !isReference
                    && citationPresentation.declared
                    && !NO_CITATIONS_TYPES.has(effectiveBlock.type);
                const textRun = new TextRun({ text, ...baseRunProps });

                // Inline marks (bold, italic, underline, links…) apply to every textual block, with or
                // without a declared citation contract: the Canvas always renders them, so Word must too.
                // Model-defined blocks carry serialized metadata and stay literal.
                const paragraphOptions: any = {
                    children: hasCitations
                            ? parseMarkdownAndCitationRuns(text, tagMap, baseRunProps, wordCitationLcid, citationPresentation, sourceTagMap)
                            : isModelDefinedBlock
                                ? [textRun]
                                : parseMarkdownLiteralRuns(text, baseRunProps),
                    spacing: bodySpacing,
                };

                // The model may describe a reference through semantic metadata
                // while retaining a custom visual block type.
                if (isReference) {
                    if (citationStyle === 'apa7') {
                        paragraphOptions.style = 'Bibliography';
                    }
                    // APA: 0.5 in hanging indent. IEEE: the [n] label hangs 0.25 in, justified.
                    paragraphOptions.indent = isIeee ? { left: 360, hanging: 360 } : { left: 720, hanging: 720 };
                    if (isIeee) paragraphOptions.alignment = AlignmentType.JUSTIFIED;
                } else if (isSrs && (getSrsHeadingLevel(effectiveBlock) > 0 || effectiveBlock.type === 'Paragraph' || effectiveBlock.type === 'ListItem')) {
                    const srsIndex = typeof block.__originalIndex === 'number' ? block.__originalIndex : -1;
                    const depth = srsStructure?.depths[srsIndex] ?? 0;
                    const headingLevel = getSrsHeadingLevel(effectiveBlock);
                    const srsRuns = parseMarkdownAndCitationRuns(text, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap);
                    if (headingLevel > 0) {
                        const layout = getSrsHeadingLayout(headingLevel);
                        paragraphOptions.heading = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5][headingLevel - 1];
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.keepNext = true;
                        paragraphOptions.spacing = { before: 240, after: 60, line: 240, lineRule: 'auto' };
                        paragraphOptions.children = [new TextRun({ text, font: baseFont, size: layout.fontSizePt * 2, bold: true, color: '000000' })];
                        if (isSrsHeadingNumbered(effectiveBlock)) {
                            paragraphOptions.numbering = { reference: SRS_HEADINGS_NUMBERING_REFERENCE, level: headingLevel - 1 };
                        } else {
                            paragraphOptions.indent = { left: layout.textAtTwips, hanging: layout.textAtTwips - layout.numberAtTwips };
                        }
                    } else if (effectiveBlock.type === 'ListItem' && isCustomListItem(effectiveBlock)) {
                        // Numbered or nested items are native Word list items (the same numbering the Canvas
                        // computes); the item hangs from the section's body indent, which depends on its depth.
                        const listInfo = listMarkers.get(index);
                        const hanging = 360;
                        const left = getSrsBodyIndentTwips(depth) + hanging * ((listInfo?.level ?? 0) + 1);
                        if (listInfo) {
                            paragraphOptions.numbering = { reference: listInfo.reference, level: listInfo.level, instance: listInfo.instance };
                        }
                        paragraphOptions.indent = { left, hanging };
                        paragraphOptions.keepLines = true;
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.spacing = { ...bodySpacing, after: 40 };
                        paragraphOptions.children = srsRuns;
                    } else if (effectiveBlock.type === 'ListItem') {
                        paragraphOptions.numbering = { reference: SRS_BULLETS_NUMBERING_REFERENCE, level: Math.min(depth, 5) };
                        paragraphOptions.keepLines = true;
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.spacing = { ...bodySpacing, after: 40 };
                        paragraphOptions.children = srsRuns;
                    } else {
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.indent = { left: getSrsBodyIndentTwips(depth) };
                        paragraphOptions.children = srsRuns;
                    }
                } else switch (effectiveBlock.type) {
                    case 'Title':
                    case 'Heading1':
                    case 'ReferenceHeading':
                        paragraphOptions.alignment = AlignmentType.CENTER;
                        paragraphOptions.heading = HeadingLevel.HEADING_1;
                        if (isIeee) paragraphOptions.spacing = IEEE_HEADING1_SPACING;
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading2':
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.heading = HeadingLevel.HEADING_2;
                        if (isIeee) paragraphOptions.spacing = IEEE_SUBHEADING_SPACING;
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading3':
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.heading = HeadingLevel.HEADING_3;
                        if (isIeee) {
                            paragraphOptions.spacing = IEEE_SUBHEADING_SPACING;
                            paragraphOptions.indent = { firstLine: IEEE_INDENT_TWIPS };
                        }
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading4':
                    case 'Heading5': {
                        paragraphOptions.heading = effectiveBlock.type === 'Heading4' ? HeadingLevel.HEADING_4 : HeadingLevel.HEADING_5;
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.indent = { firstLine: isIeee ? IEEE_INDENT_TWIPS : 720 }; // APA 7: H4/H5 son párrafos con sangría de primera línea (igual que Paragraph); IEEE: 0.2 in
                        // The model can declare the inline split without making a
                        // period or a space into a language-specific parser rule.
                        if (inlineHeadingPresentation.declared) {
                            const continuationText = `${inlineHeadingPresentation.separator}${inlineHeadingPresentation.text}`;
                            paragraphOptions.children = [
                                ...(inlineHeadingPresentation.heading ? [new TextRun({
                                    text: inlineHeadingPresentation.heading,
                                    font: baseFont,
                                    size: bodyRunSize,
                                    bold: !isIeee,
                                    italics: isIeee || effectiveBlock.type === 'Heading5',
                                    color: '000000',
                                })] : []),
                                ...(continuationText
                                    ? parseMarkdownAndCitationRuns(continuationText, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap)
                                    : []),
                            ];
                        } else {
                            // Legacy blocks can still use the historic ". " split,
                            // but omission now preserves text rather than adding a
                            // period chosen by the runtime.
                            const dotIdx = text.indexOf('. ');
                            if (dotIdx > -1) {
                            const continuationText = text.slice(dotIdx + 2);
                            paragraphOptions.children = [
                                new TextRun({
                                    text: text.slice(0, dotIdx + 1),
                                    font: baseFont,
                                    size: bodyRunSize,
                                    bold: !isIeee,
                                    italics: isIeee || effectiveBlock.type === 'Heading5',
                                    color: '000000'
                                }),
                                new TextRun({
                                    text: ' ',
                                    font: baseFont,
                                    size: bodyRunSize,
                                    color: '000000'
                                }),
                                ...parseMarkdownAndCitationRuns(continuationText, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap),
                            ];
                            } else {
                            paragraphOptions.children = [
                                new TextRun({
                                    text,
                                    font: baseFont,
                                    size: bodyRunSize,
                                    bold: !isIeee,
                                    italics: isIeee || effectiveBlock.type === 'Heading5',
                                    color: '000000'
                                }),
                            ];
                            }
                        }
                        break;
                    }
                    case 'BlockQuote': // APA 7 §8.27: indented 0.5in from left margin only, no first-line indent
                        paragraphOptions.indent = { left: 720 };
                        break;
                    case 'AuthorNote':
                    case 'Footnote':
                    case 'Endnote':
                    case 'Appendix':
                    case 'Note':
                    case 'Keywords':
                        paragraphOptions.indent = isIeee ? {} : { firstLine: 720 };
                        break;
                    case 'Abstract': {
                        // APA 7: sin sangría, se precede con un párrafo de título centrado+bold
                        paragraphOptions.indent = {}; // sin sangría primera línea
                        const kw = effectiveBlock.metadata?.keywords;
                        const kwStr = Array.isArray(kw) ? kw.join(', ') : (typeof kw === 'string' ? kw : '');
                        const abstractLabel = resolvePresentationLabel(effectiveBlock, presentationContext, 'abstract', { includeMetadataLabel: true });
                        const keywordsLabel = resolvePresentationLabel(effectiveBlock, presentationContext, 'keywords');
                        if (isIeee) {
                            const paragraphs = [
                                new Paragraph({
                                    children: [
                                        ...(abstractLabel ? [new TextRun({ text: `${abstractLabel} `, font: baseFont, size: bodyRunSize, bold: true, color: '000000' })] : []),
                                        ...(citationPresentation.declared
                                            ? parseMarkdownAndCitationRuns(text, tagMap, { font: baseFont, size: bodyRunSize, color: '000000' }, wordCitationLcid, citationPresentation, sourceTagMap)
                                            : parseMarkdownLiteralRuns(text, { font: baseFont, size: bodyRunSize, color: '000000' })),
                                    ],
                                    alignment: AlignmentType.JUSTIFIED,
                                    spacing: bodySpacing,
                                }),
                            ];
                            if (kwStr) {
                                paragraphs.push(new Paragraph({
                                    children: [
                                        ...(keywordsLabel ? [new TextRun({ text: `${keywordsLabel} `, font: baseFont, size: bodyRunSize, bold: true, color: '000000' })] : []),
                                        new TextRun({ text: kwStr, font: baseFont, size: bodyRunSize, color: '000000' }),
                                    ],
                                    alignment: AlignmentType.JUSTIFIED,
                                    spacing: bodySpacing,
                                }));
                            }
                            return paragraphs;
                        }
                        const keywordsParagraph = kwStr ? new Paragraph({
                            children: [
                                ...(keywordsLabel ? [new TextRun({ text: `${keywordsLabel} `, font: baseFont, size: bodyRunSize, italics: true, color: '000000' })] : []),
                                new TextRun({ text: kwStr, font: baseFont, size: bodyRunSize, color: '000000' }),
                            ],
                            spacing: bodySpacing,
                            indent: { firstLine: 720 },
                        }) : null;
                        return [
                            ...(abstractLabel ? [new Paragraph({
                                children: [new TextRun({ text: abstractLabel, font: baseFont, size: bodyRunSize, bold: true, color: '000000' })],
                                alignment: AlignmentType.CENTER,
                                spacing: bodySpacing,
                            })] : []),
                            new Paragraph(paragraphOptions),
                            ...(keywordsParagraph ? [keywordsParagraph] : []),
                        ];
                    }
                    case 'ListItem': {
                        // A native Word list item: bullet at the margin, text at 0.5" (APA), deeper per level.
                        // The numbering definition (see buildListNumberingConfig) owns marker and indentation.
                        const listInfo = listMarkers.get(index);
                        if (listInfo) {
                            paragraphOptions.numbering = { reference: listInfo.reference, level: listInfo.level, instance: listInfo.instance };
                        }
                        paragraphOptions.keepLines = true; // Keep each list item together (multi-line)
                        paragraphOptions.children = parseMarkdownAndCitationRuns(text, tagMap, baseRunProps, wordCitationLcid, citationPresentation, sourceTagMap);
                        break;
                    }
                    case 'Equation': {
                        // Collect equation data for OMML post-processing; emit a placeholder paragraph
                        const eqIdx = equationBlocks.length;
                        equationBlocks.push({
                            index: eqIdx,
                            latex: text,
                            number: effectiveBlock.metadata?.number ?? null,
                            // An equation imported from Word and not edited since keeps its original OMML.
                            ...(typeof effectiveBlock.metadata?.omml === 'string' && effectiveBlock.metadata?.ommlLatex === text ? { omml: effectiveBlock.metadata.omml } : {}),
                        });
                        paragraphOptions.alignment = AlignmentType.CENTER;
                        paragraphOptions.children = [new TextRun({ text: eqPlaceholderText(eqIdx), font: baseFont, size: bodyRunSize })];
                        break;
                    }
                    case 'Paragraph':
                    default:
                        paragraphOptions.indent = { firstLine: isIeee ? IEEE_INDENT_TWIPS : 720 };
                        if (isIeee) paragraphOptions.alignment = AlignmentType.JUSTIFIED;
                        break;
                }

                // Wrap paragraph children with Word comment markers if this block has comments
                const origIdx: number = typeof block.__originalIndex === 'number' ? block.__originalIndex : -1;
                const commentNums = origIdx >= 0 ? (blockIndexToCommentNums.get(origIdx) ?? []) : [];
                if (commentNums.length > 0 && Array.isArray(paragraphOptions.children)) {
                    const wrapped: any[] = [];
                    for (const cNum of commentNums) {
                        wrapped.push(new CommentRangeStart(cNum));
                    }
                    wrapped.push(...paragraphOptions.children);
                    for (const cNum of commentNums) {
                        wrapped.push(new CommentRangeEnd(cNum));
                        wrapped.push(new TextRun({ children: [new CommentReference(cNum)], font: baseFont, size: 24 }));
                    }
                    paragraphOptions.children = wrapped;
                }

                // APA starts the reference list on a new page; IEEE and the SRS keep it in the flow.
                if (!isSrs && !isIeee && isReferenceHeadingBlock(effectiveBlock)) {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreak = previousBlock
                        && !['TitlePage', 'PageBreak', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);

                    return [
                        ...(needsPageBreak ? [new Paragraph({ children: [new PageBreak()] })] : []),
                        new Paragraph(paragraphOptions),
                    ];
                }

                return [new Paragraph(paragraphOptions)];
            }),
        }],
    });

    const rawBuffer = await Packer.toBuffer(doc);

    const hasToc = blocks.some((b: any) => b.type === 'TableOfContents');
    const hasTof = blocks.some((b: any) => b.type === 'TableOfFigures');
    const hasTot = blocks.some((b: any) => b.type === 'TableOfTables');
    const hasEquations = equationBlocks.length > 0;
    const hasTables = blocks.some((b: any) => b.type === 'Table');
    const hasFigures = blocks.some((b: any) => b.type === 'Figure');
    // The SRS always embeds its state so that re-importing restores the format.
    const needsLosslessCustomState = hasModelDefinedBlocks(blocks) || isSrs;
    const embeddedState = { blocks, comments: docComments || [], ...(isSrs ? { documentFormat } : {}) };
    // IEEE previously skipped bibliography embedding because its legacy exporter
    // did not create native Word citation fields.  Keep that fast path only
    // when no model-declared source IDs need to be linked by Word.
    if (citationStyle === 'ieee' && sourceTagMap.size === 0) {
        const zip = await JSZip.loadAsync(rawBuffer);
        if (Number(presentationContext.layout.columns ?? presentationContext.word.columns) === 2) {
            const docXmlFile = zip.file('word/document.xml');
            if (docXmlFile) {
                zip.file('word/document.xml', injectIeeeTwoColumnSections(await docXmlFile.async('string')));
            }
        }
        await applyWordDocumentLocale(zip, wordDocumentLocale);
        if (needsLosslessCustomState) {
            await attachEmbeddedEditorState(zip, embeddedState);
        }
        return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    }
    const needsBibliographySources = references.length > 0 && (citationStyle === 'apa7' || sourceTagMap.size > 0);
    if (!needsBibliographySources && !hasToc && !hasTof && !hasTot && !hasEquations && !hasTables && !hasFigures) {
        if (needsLosslessCustomState || wordDocumentLocale) {
            const zip = await JSZip.loadAsync(rawBuffer);
            await applyWordDocumentLocale(zip, wordDocumentLocale);
            if (needsLosslessCustomState) {
                await attachEmbeddedEditorState(zip, embeddedState);
            }
            return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
        }
        return rawBuffer;
    }

    // Inject Bibliography XML and/or TOC field using JSZip
    const zip = await JSZip.loadAsync(rawBuffer);
    if (citationStyle === 'ieee' && Number(presentationContext.layout.columns ?? presentationContext.word.columns) === 2) {
        const docXmlFile = zip.file('word/document.xml');
        if (docXmlFile) {
            zip.file('word/document.xml', injectIeeeTwoColumnSections(await docXmlFile.async('string')));
        }
    }
    await applyWordDocumentLocale(zip, wordDocumentLocale);

    // 1. Build b:Sources XML (bibliography)
    const root = create({ version: '1.0', encoding: 'UTF-8', standalone: true })
        .ele('b:Sources', {
            'xmlns:b': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'xmlns': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'SelectedStyle': citationStyle === 'ieee' ? '\\IEEE2006.xsl' : '\\APASeventhEdition.xsl',
            'StyleName': citationStyle === 'ieee' ? 'IEEE' : 'APA',
            'Version': citationStyle === 'ieee' ? '2006' : '7',
        });

    refsWithSuffixes.forEach((ref, index) => {
        const tag = `Ref${index + 1}`;
        const sourceType = normalizeSourceType(ref);
        const source = root.ele('b:Source');
        source.ele('b:Tag').txt(tag).up()
            .ele('b:SourceType').txt(sourceType).up();
        if (wordCitationLcid) source.ele('b:LCID').txt(wordCitationLcid).up();
        source.ele('b:RefOrder').txt(String(index + 1)).up();

        const resolvedAuthors = resolveAuthors(ref);
        if (resolvedAuthors.length > 0 || ref.editor) {
            const authorRoleByType: Record<string, string> = {
                Art: 'Artist',
                Interview: 'Interviewee',
            };
            const contributorsNode = source.ele('b:Author');
            const authorRole = ref.authorRole?.trim() || authorRoleByType[sourceType] || 'Author';
            if (resolvedAuthors.length > 0) {
                const authorNode = contributorsNode.ele(`b:${authorRole}`);
                const onlyCorporate = resolvedAuthors.every(author => Boolean(author.corporate));
                if (onlyCorporate) {
                    authorNode.ele('b:Corporate').txt(resolvedAuthors.map(author => author.corporate).filter(Boolean).join('; ')).up();
                } else {
                const nameList = authorNode.ele('b:NameList');
                    resolvedAuthors.forEach(author => {
                    const person = nameList.ele('b:Person');
                        if (author.corporate) person.ele('b:Last').txt(author.corporate).up();
                        else if (author.last) person.ele('b:Last').txt(author.last).up();
                    if (author.first) person.ele('b:First').txt(author.first).up();
                    person.up();
                });
                nameList.up();
                }
                authorNode.up();
            }
            if (ref.editor) {
                contributorsNode.ele('b:Editor').ele('b:Corporate').txt(String(ref.editor)).up().up();
            }
            contributorsNode.up();
        }

        if (ref.title) source.ele('b:Title').txt(String(ref.title)).up();
        if (ref.year) source.ele('b:Year').txt(String(ref.year)).up();

        const pub = ref.publisher?.trim() || '';
        const site = ref.siteName?.trim() || '';

        if (sourceType === 'InternetSite' || sourceType === 'DocumentFromInternetSite') {
            if (site) {
                source.ele('b:InternetSiteTitle').txt(site).up();
            } else if (pub) {
                source.ele('b:InternetSiteTitle').txt(pub).up();
            }
        } else {
            if (pub) {
                source.ele('b:Publisher').txt(pub).up();
            } else if (site) {
                source.ele('b:Publisher').txt(site).up();
            }
        }

        if (ref.edition) {
            source.ele('b:Edition').txt(String(ref.edition).trim()).up();
        }
        if (ref.bookTitle) source.ele('b:BookTitle').txt(String(ref.bookTitle)).up();
        if (ref.city) source.ele('b:City').txt(String(ref.city)).up();
        if (ref.journal) source.ele('b:JournalName').txt(String(ref.journal)).up();
        if (ref.volume) source.ele('b:Volume').txt(String(ref.volume)).up();
        if (ref.issue) source.ele('b:Issue').txt(String(ref.issue)).up();
        if (ref.pages) source.ele('b:Pages').txt(String(ref.pages)).up();
        if (ref.url) source.ele('b:URL').txt(String(ref.url)).up();
        const wordFieldMap: Array<[keyof ReferenceMetadata, string]> = [
            ['medium', 'Medium'],
            ['conferenceName', 'ConferenceName'],
            ['thesisType', 'ThesisType'],
            ['institution', 'Institution'],
            ['department', 'Department'],
            ['countryRegion', 'CountryRegion'],
            ['distributor', 'Distributor'],
            ['productionCompany', 'ProductionCompany'],
            ['broadcaster', 'Broadcaster'],
            ['albumTitle', 'AlbumTitle'],
            ['recordingNumber', 'RecordingNumber'],
            ['theater', 'Theater'],
            ['court', 'Court'],
            ['caseNumber', 'CaseNumber'],
            ['reporter', 'Reporter'],
            ['patentNumber', 'PatentNumber'],
            ['version', 'Version'],
            ['numberVolumes', 'NumberVolumes'],
        ];
        wordFieldMap.forEach(([metadataKey, xmlName]) => {
            const value = ref[metadataKey];
            if (value) source.ele(`b:${xmlName}`).txt(String(value)).up();
        });
        
        if (ref.doi) {
            const cleanDoi = sanitizeDoi(ref.doi);
            source.ele('b:StandardNumber').txt(cleanDoi).up();
            // Some Word versions look for DOI in Comments for parsing
            source.ele('b:Comments').txt(`DOI: ${cleanDoi}`).up();
        }
    });

    const sourcesXml = root.end({ prettyPrint: true });

    // 2. customXml/item1.xml
    zip.file('customXml/item1.xml', sourcesXml);

    // 3. customXml/itemProps1.xml  (GUID links item to bibliography schema)
    const guid = crypto.randomUUID().toUpperCase();
    const itemPropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{${guid}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://schemas.openxmlformats.org/officeDocument/2006/bibliography"/></ds:schemaRefs></ds:datastoreItem>`;
    zip.file('customXml/itemProps1.xml', itemPropsXml);

    // 4. customXml/_rels/item1.xml.rels  (required: links item1.xml → itemProps1.xml)
    const itemRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>`;
    zip.file('customXml/_rels/item1.xml.rels', itemRelsXml);

    // 4b. customXml/item2.xml — canvas block data for lossless round-trip re-import
    await attachEmbeddedEditorState(zip, embeddedState);

    // 5. [Content_Types].xml — add Override ONLY for itemProps1 (item1.xml is covered by Default xml)
    const contentTypesFile = zip.file('[Content_Types].xml');
    if (contentTypesFile) {
        let ct = await contentTypesFile.async('string');
        if (!ct.includes('customXml/itemProps1.xml')) {
            ct = ct.replace('</Types>', `<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>`);
        }
        zip.file('[Content_Types].xml', ct);
    }

    // 6. word/_rels/document.xml.rels — customXml relationship goes here (NOT in _rels/.rels)
    //    Target is ../customXml/item1.xml (relative from word/ folder)
    const docRelsFile = zip.file('word/_rels/document.xml.rels');
    if (docRelsFile) {
        let rels = await docRelsFile.async('string');
        if (!rels.includes('customXml/item1.xml')) {
            const rel = `<Relationship Id="rIdBib1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/>`;
            rels = rels.replace('</Relationships>', rel + '</Relationships>');
        }
        zip.file('word/_rels/document.xml.rels', rels);
    }

    // 7. Convert w:fldSimple CITATION fields → w:sdt with <w:citation/> + complex fldChar fields.
    //    Word only shows "Editar cita / Editar fuente" when the field is inside an SDT with <w:citation/>.
    //    Also wrap consecutive Bibliography-styled paragraphs in w:sdt with <w:bibliography/> so
    //    Word's "Actualizar citas y bibliografía" button can update the list.
    const docXmlFile = zip.file('word/document.xml');
    if (docXmlFile) {
        let docXml = await docXmlFile.async('string');

        // 7a. CITATION fldSimple → w:sdt<w:citation/>
        const FLD_RE = /<w:fldSimple w:instr="([^"]+)">([\s\S]*?)<\/w:fldSimple>/g;
        docXml = docXml.replace(FLD_RE, (match, instr, innerRuns) => {
            const unescapedInstr = instr.replace(/&quot;/g, '"');
            if (unescapedInstr.includes('CITATION')) {
                const tMatch = innerRuns.match(/<w:t[^>]*>([^<]*)<\/w:t>/);
                const cachedText = tMatch ? tMatch[1] : '';
                const rPrMatch = innerRuns.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/);
                const rPr = rPrMatch ? `<w:rPr>${rPrMatch[1]}</w:rPr>` : '';
                return [
                    `<w:sdt>`,
                    `<w:sdtPr><w:citation/></w:sdtPr>`,
                    `<w:sdtEndPr/>`,
                    `<w:sdtContent>`,
                    `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>`,
                    `<w:r>${rPr}<w:instrText xml:space="preserve">${unescapedInstr}</w:instrText></w:r>`,
                    `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>`,
                    `<w:r>${rPr}<w:t xml:space="preserve">${cachedText}</w:t></w:r>`,
                    `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`,
                    `</w:sdtContent>`,
                    `</w:sdt>`,
                ].join('');
            }
            if (unescapedInstr.startsWith('TC ')) {
                const rPr = `<w:rPr><w:vanish/></w:rPr>`;
                return [
                    `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>`,
                    `<w:r>${rPr}<w:instrText xml:space="preserve">${unescapedInstr}</w:instrText></w:r>`,
                    `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>`,
                    `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`,
                ].join('');
            }
            return match;
        });

        // 7b. Build bibliography SDT structure matching exactly what Word's "Insertar bibliografía" produces.
        //     Word uses TWO nested SDTs:
        //     - Outer: docPartGallery="Bibliographies" — wraps heading + inner SDT
        //     - Inner: <w:bibliography/> — contains BIBLIOGRAPHY fldChar + cached reference paragraphs
        //     Without the outer SDT, Word's "Actualizar citas y bibliografía" does not detect the section.

        const sdtId  = Math.floor(Math.random() * 2147483647);
        const sdtId2 = Math.floor(Math.random() * 2147483647);

        // (?:(?!<\/w:p>)[\s\S])*? prevents crossing </w:p> before finding pStyle, so only genuine
        // Bibliography paragraphs are matched (not preceding normal paragraphs).
        const BIBLIO_BLOCK_RE = /((?:<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Bibliography"\s*\/>[\s\S]*?<\/w:p>\s*)+)/g;

        const FIELD_BEGIN = `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:instrText>BIBLIOGRAPHY</w:instrText></w:r>` +
            `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
        const FIELD_END_PARA = `<w:p><w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p>`;

        // Include a heading only when the JSON explicitly identifies it as a
        // bibliography heading; never infer that role from translated words.
        const referenceHeading = blocks.find(isReferenceHeadingBlock);
        const referenceHeadingText = typeof referenceHeading?.text === 'string'
            ? escapeWordXml(referenceHeading.text.trim())
            : '';
        const escapedReferenceHeadingText = referenceHeadingText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const HEADING_RE = referenceHeadingText
            ? new RegExp(`(<w:p[ >](?:(?!<\\/w:p>)[\\s\\S])*?<w:pStyle w:val="Heading1"\\s*\\/>(?:(?!<\\/w:p>)[\\s\\S])*?<w:t[^>]*>${escapedReferenceHeadingText}<\\/w:t>(?:(?!<\\/w:p>)[\\s\\S])*?<\\/w:p>\\s*)((?:<w:p[ >](?:(?!<\\/w:p>)[\\s\\S])*?<w:pStyle w:val="Bibliography"\\s*\\/>[\\s\\S]*?<\\/w:p>\\s*)+)`, 'g')
            : null;

        let replaced = false;
        if (HEADING_RE) docXml = docXml.replace(HEADING_RE, (_, headingPara, biblioParas) => {
            replaced = true;
            const withBegin = biblioParas.replace('</w:pPr>', '</w:pPr>' + FIELD_BEGIN);
            const innerSdt = [
                `<w:sdt>`,
                `<w:sdtPr><w:id w:val="${sdtId}"/><w:bibliography/></w:sdtPr>`,
                `<w:sdtEndPr/>`,
                `<w:sdtContent>`,
                withBegin,
                FIELD_END_PARA,
                `</w:sdtContent>`,
                `</w:sdt>`,
            ].join('');
            return [
                `<w:sdt>`,
                `<w:sdtPr><w:id w:val="${sdtId2}"/><w:docPartObj><w:docPartGallery w:val="Bibliographies"/><w:docPartUnique/></w:docPartObj></w:sdtPr>`,
                `<w:sdtEndPr/>`,
                `<w:sdtContent>`,
                headingPara,
                innerSdt,
                `</w:sdtContent>`,
                `</w:sdt>`,
            ].join('');
        });

        // Fallback: if no explicitly declared bibliography heading was found,
        // wrap only the bibliography block.
        if (!replaced) {
            docXml = docXml.replace(BIBLIO_BLOCK_RE, (biblioParas) => {
                const withBegin = biblioParas.replace('</w:pPr>', '</w:pPr>' + FIELD_BEGIN);
                return [
                    `<w:sdt>`,
                    `<w:sdtPr><w:id w:val="${sdtId}"/><w:bibliography/></w:sdtPr>`,
                    `<w:sdtEndPr/>`,
                    `<w:sdtContent>`,
                    withBegin,
                    FIELD_END_PARA,
                    `</w:sdtContent>`,
                    `</w:sdt>`,
                ].join('');
            });
        }

        // 8. Replace TOC placeholder with Word TOC field (dirty=true → Word updates on open)
        if (hasToc) {
            const tocBlock = blocks.find((block: any) => block?.type === 'TableOfContents');
            const tocArgs = {
                locale: resolvePresentationLocale(tocBlock, presentationContext),
                title: resolveNavigationTitle(tocBlock, presentationContext, 'tableOfContents'),
                instruction: resolveNavigationInstruction(tocBlock, 'tableOfContents'),
            };
            const tocXml = isSrs
                ? buildSrsTocFieldXml({ ...tocArgs, font: baseFont })
                : buildTocFieldXml(tocArgs);
            docXml = replacePlaceholderParagraph(docXml, TOC_PLACEHOLDER, tocXml);
        }

        // 8b. Replace TOF placeholder with Word Table of Figures field
        if (hasTof) {
            const tofBlock = blocks.find((block: any) => block?.type === 'TableOfFigures');
            const tofXml = buildTofFieldXml({
                locale: resolvePresentationLocale(tofBlock, presentationContext),
                title: resolveNavigationTitle(tofBlock, presentationContext, 'tableOfFigures'),
                instruction: resolveNavigationInstruction(tofBlock, 'tableOfFigures'),
            });
            docXml = replacePlaceholderParagraph(docXml, TOF_PLACEHOLDER, tofXml);
        }

        // 8c. Replace table-list placeholder with Word caption TOC for tables/cuadros
        if (hasTot) {
            const totBlock = blocks.find((block: any) => block?.type === 'TableOfTables');
            const totXml = buildTotFieldXml({
                locale: resolvePresentationLocale(totBlock, presentationContext),
                title: resolveNavigationTitle(totBlock, presentationContext, 'tableOfTables'),
                instruction: resolveNavigationInstruction(totBlock, 'tableOfTables'),
            });
            docXml = replacePlaceholderParagraph(docXml, TOT_PLACEHOLDER, totXml);
        }

        // 9. Replace equation placeholders with OMML XML
        if (equationBlocks.length > 0) {
            // xmlns:m must be declared on the root <w:document> element — Word requires it there
            if (!docXml.includes('xmlns:m=')) {
                docXml = docXml.replace('<w:document ', `<w:document xmlns:m="${OMML_NAMESPACE}" `);
            }
            for (const eq of equationBlocks) {
                const placeholder = eqPlaceholderText(eq.index);
                const ommlXml = buildEquationXml(eq.latex, eq.number, eq.omml);
                docXml = replacePlaceholderParagraph(docXml, placeholder, ommlXml);
            }
        }

        zip.file('word/document.xml', docXml);
    }

    // Patch settings.xml: disable the "update fields on open" prompt caused by HYPERLINK/TOC fields
    const settingsFile = zip.file('word/settings.xml');
    if (settingsFile) {
        let settingsXml = await settingsFile.async('string');
        // Remove any existing updateFields element to avoid duplicates, then insert with val="0"
        settingsXml = settingsXml.replace(/<w:updateFields[^>]*\/>/g, '');
        settingsXml = settingsXml.replace('</w:settings>', '<w:updateFields w:val="0"/></w:settings>');
        zip.file('word/settings.xml', settingsXml);
    }

    // (No w:bibliographyStyle injection — Word itself does not add this element)

    return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

export async function generateApaDocxBuffer(
    blocks: any[],
    docComments?: Array<{ text: string; blockIndices: number[]; selection: string; author?: string; date?: string }>,
): Promise<Buffer> {
    return generateDocxBuffer(blocks, docComments, { citationStyle: 'apa7' });
}

