import { Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak, Header, PageNumber, SimpleField, Table, TableRow, TableCell, BorderStyle, WidthType, ImageRun, HeadingLevel, VerticalAlign, ExternalHyperlink, TabStopType, CommentRangeStart, CommentRangeEnd, CommentReference } from 'docx';
import sharp from 'sharp';
import { log } from './logger';
import { buildEquationXml, eqPlaceholderText, OMML_NAMESPACE } from './ommlGenerator';
import { getCitationStyleProfile, normalizeApaPaperType, normalizeCitationStyle, type ApaPaperType, type CitationStyle } from './citationStyle';
import { applyIeeeReferenceNumbering, formatIeeeReferenceText } from './ieeeReferences';
import { applyApaReferenceYearSuffixes, isApaLayoutSuppressed, normalizeApaLayoutBlocks } from './formatValidation';

/** Lee ancho y alto en píxeles de un buffer PNG o JPEG sin dependencias externas. */
function getImageDimensions(buf: Buffer): { width: number; height: number } | null {
    try {
        // PNG: firma 8 bytes, luego chunk IHDR con width@16 height@20
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
        // JPEG: buscar marcador SOF (0xFF 0xC0/C1/C2) que contiene height y width
        if (buf[0] === 0xff && buf[1] === 0xd8) {
            let i = 2;
            while (i < buf.length - 8) {
                if (buf[i] !== 0xff) break;
                const marker = buf[i + 1];
                const len = buf.readUInt16BE(i + 2);
                if ((marker >= 0xc0 && marker <= 0xc3) || marker === 0xc9 || marker === 0xca) {
                    return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
                }
                i += 2 + len;
            }
        }
    } catch { /* ignorar */ }
    return null;
}
import JSZip from 'jszip';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';
import { attachEmbeddedEditorState } from './docxEmbeddedState';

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
};

const WORD_CITATION_LCID = '1033';

function pickDefinedReferenceFields(reference: ReferenceMetadata): ReferenceMetadata {
    return Object.fromEntries(
        Object.entries(reference).filter(([, value]) => value !== undefined && value !== null && value !== '')
    ) as ReferenceMetadata;
}

/** Robustly strips edition parentheticals from a title string to avoid accumulation. */
function stripEditionFromTitle(title: string, editionStr: string, editionRaw: string): string {
    let t = title.trim();
    if (!t) return t;

    // Build unique set of possible edition strings to strip
    const editionsToStrip = new Set<string>();
    if (editionStr) editionsToStrip.add(editionStr.trim());
    if (editionRaw) {
        const r = editionRaw.trim();
        editionsToStrip.add(`(${r} ed.)`);
        editionsToStrip.add(`(${r}.ª ed.)`);
        editionsToStrip.add(`(${r}ª ed.)`);
        editionsToStrip.add(`(${r} ed)`);
        editionsToStrip.add(`(${r}. ed.)`);
    }

    const sortedEditions = Array.from(editionsToStrip).sort((a, b) => b.length - a.length);

    for (const ed of sortedEditions) {
        const escaped = ed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Match globally to clean up nested or repeated editions
        const re = new RegExp(escaped, 'gi');
        t = t.replace(re, '').trim();
    }
    
    // Generic recursive cleaner for any "(... ed.)" structure
    const genericEditionRe = /\s*\([^()]*\b(?:ed|edition|edicion|edición|edn)\.?\b[^()]*\)\.?/gi;
    let lastT = '';
    while (t !== lastT) {
        lastT = t;
        t = t.replace(genericEditionRe, '').trim();
    }

    // New: Clean up unbalanced leading parentheses or residual numeric editions (e.g. "(6")
    // This handles the "Kalmanovitz" case where an outer paren was left after inner stripping
    t = t.replace(/\s*\(\d+\s*$/, '').trim(); 
    t = t.replace(/\s*\(\s*$/, '').trim();

    // Clean up any lingering mismatched parentheses or double spaces caused by the stripping
    return t.replace(/\s+/g, ' ').replace(/\(\s+\)/g, '').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
}

/** 
 * Deduplicates fields where a sentence or title part was erroneously appended to multiple fields 
 * (common in manual text parsing or redundant AI enrichment). 
 */
function deduplicateReferenceMetadata(ref: ReferenceMetadata): ReferenceMetadata {
    let title = ref.title?.trim() || '';
    const sources = [ref.publisher, ref.siteName, ref.journal].map(s => s?.trim()).filter(Boolean) as string[];

    for (const source of sources) {
        if (!source || source.length < 5) continue; // too short to safely deduplicate
        const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Case insensitive match at the end of the title
        const re = new RegExp(`[\\s.]*${escaped}[\\s.]*$`, 'i');
        if (re.test(title)) {
            title = title.replace(re, '').trim();
        }
    }

    return { ...ref, title };
}

function resolveReferenceMetadata(block: any): ReferenceMetadata {
    const metadata = (block?.metadata ?? {}) as ReferenceMetadata;
    const text = typeof block?.text === 'string' ? block.text.trim() : '';

    if (!text) {
        return metadata;
    }

    const parsed = parseReferenceText(text);
    const parsedFields = pickDefinedReferenceFields(parsed);

    // Edition strings from metadata (the authoritative source)
    const editionFmt = metadata.editionFormatted?.trim() || '';
    const editionRaw = metadata.edition?.trim() || '';

    // Strip the edition from both to find the "pure" title
    const strippedParsedTitle = stripEditionFromTitle(parsedFields.title || '', editionFmt, editionRaw);
    const strippedMetaTitle = stripEditionFromTitle(metadata.title || '', editionFmt, editionRaw);

    // Pick the most informative title
    const bestTitle = strippedMetaTitle && strippedMetaTitle.length >= strippedParsedTitle.length
        ? strippedMetaTitle
        : (strippedParsedTitle || strippedMetaTitle);

    // Final consolidated metadata
    const finalRef = {
        ...parsedFields,
        ...metadata,
        title: bestTitle,
        author: metadata.author || parsedFields.author,
        authors: metadata.authors || parsedFields.authors,
        year: metadata.year || parsedFields.year,
        // Always preserve metadata edition fields exactly
        edition: metadata.edition,
        editionFormatted: metadata.editionFormatted,
    };

    // Deduplicate title vs publisher/journal to prevent "Title. Title." patterns
    return deduplicateReferenceMetadata(finalRef);
}

function normalizeSourceType(ref: ReferenceMetadata): string {
    const type = ref.type;
    const hasEdition = !!(ref.edition || ref.editionFormatted);
    const hasPublisher = !!ref.publisher;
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

    if (type && wordSourceTypes.has(type)) {
        if ((type === 'InternetSite' || type === 'DocumentFromInternetSite') && hasEdition) return 'Book';
        return type;
    }

    switch (type) {
        case 'JournalArticle':
        case 'ArticleInAPeriodical':
            return 'JournalArticle';
        case 'BookSection':
            return 'BookSection';
        case 'Report':
            return 'Report';
        case 'Book':
            return 'Book';
        case 'InternetSite':
        case 'DocumentFromInternetSite':
        case 'WebSite':
            // APA 7: If it has an edition or a specific publisher, it's better represented as a Book/Report in Word
            // to ensure those fields are actually rendered in the bibliography.
            if (hasEdition) return 'Book';
            return 'InternetSite';
        default:
            if (hasEdition) return 'Book';
            if (hasPublisher) return 'Report';
            return 'Book';
    }
}

function normalizeYear(year?: string, lang: 'en' | 'es' = 'es'): string {
    if (!year) return lang === 'en' ? 'n.d.' : 's.f.';
    if (year === 'n.d.' && lang === 'es') return 's.f.';
    if (year === 's.f.' && lang === 'en') return 'n.d.';
    return year;
}

function detectDocLang(blocks: any[]): 'en' | 'es' {
    const titlePage = blocks.find((b: any) => b.type === 'TitlePage');
    const lang = titlePage?.metadata?.lang?.trim().toLowerCase();
    return lang === 'en' ? 'en' : 'es';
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

const REFERENCE_HEADING_LABELS = /^(referencias?|references?|bibliograf[ií]a|bibliography)$/i;

function isReferenceHeadingBlock(block: any): boolean {
    if (!['Heading1', 'Heading2'].includes(block?.type)) return false;
    const text = typeof block?.text === 'string' ? block.text.trim() : '';
    return REFERENCE_HEADING_LABELS.test(text);
}

function isEmptyParagraphBlock(block: any): boolean {
    return block?.type === 'Paragraph' && typeof block?.text === 'string' && block.text.trim().length === 0;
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

const fmtAuthorEntry = (a: AuthorEntry): string =>
    a.corporate ?? (a.last && a.first ? `${a.last}, ${a.first}` : a.last ?? '');

// APA 7: para rangos de páginas usar en-dash (–) en vez de guion (-)
function toEnDash(pages: string): string {
    return pages.replace(/\s*-\s*/g, '–');
}

// APA 7: si hay más de 20 autores mostrar los primeros 19, luego … y el último
function truncateAuthors(ref: { author?: string; authors?: AuthorEntry[] }, _lang: 'en' | 'es' = 'es'): string {
    const authors = resolveAuthors(ref);
    if (authors.length === 0) return ref.author?.trim() || '';
    if (authors.length === 1) return fmtAuthorEntry(authors[0]);
    if (authors.length <= 20) {
        const allButLast = authors.slice(0, -1).map(fmtAuthorEntry).join(', ');
        const last = fmtAuthorEntry(authors[authors.length - 1]);
        return `${allButLast}, & ${last}`;
    }
    const first19 = authors.slice(0, 19).map(fmtAuthorEntry).join(', ');
    const last = fmtAuthorEntry(authors[authors.length - 1]);
    return `${first19}, … ${last}`;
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

function buildReferencePlainText(ref: ReferenceMetadata, lang: 'en' | 'es' = 'es'): string {
    const author = truncateAuthors(ref, lang) || (lang === 'en' ? 'Unknown author' : 'Autor desconocido');
    const year = normalizeYear(ref.year, lang);
    const title = ref.title?.trim() || (lang === 'en' ? 'Untitled' : 'Sin título');
    const url = ref.doi ? `https://doi.org/${sanitizeDoi(ref.doi)}` : (ref.url?.trim() || '');
    const type = normalizeSourceType(ref);

    if (type === 'JournalArticle' || type === 'ArticleInAPeriodical') {
        const journal = ref.journal?.trim() || ref.publisher?.trim() || '';
        const volumeIssue = [ref.volume?.trim(), ref.issue?.trim() ? `(${ref.issue.trim()})` : '']
            .filter(Boolean)
            .join('');
        const articleTail = [journal, volumeIssue].filter(Boolean).join(', ');
        const pages = ref.pages?.trim() ? `, ${toEnDash(ref.pages.trim())}` : '';
        return [
            `${author} (${year}). ${title}.`,
            articleTail ? `${articleTail}${pages}.` : (ref.pages?.trim() ? `${toEnDash(ref.pages.trim())}.` : ''),
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (type === 'BookSection') {
        const editor = ref.editor?.trim() || '';
        const bookTitle = ref.bookTitle?.trim() || '';
        const pages = ref.pages?.trim() || '';
        const publisher = ref.publisher?.trim() || '';
        const isPlural = ref.editorPlural ?? (splitAuthors(editor).length > 1);
        const editorPart = editor ? `In ${editor} (${isPlural ? 'Eds.' : 'Ed.'}), ` : 'In ';
        return [
            `${author} (${year}). ${title}.`,
            `${editorPart}${bookTitle}${pages ? ` (pp. ${toEnDash(pages)}).` : '.'}`,
            publisher ? `${publisher}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (type === 'ConferenceProceedings') {
        return [
            `${author} (${year}). ${title}.`,
            ref.conferenceName?.trim() ? `${ref.conferenceName.trim()}.` : '',
            ref.publisher?.trim() ? `${ref.publisher.trim()}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (type === 'Patent') {
        return [
            `${author} (${year}). ${title}${ref.patentNumber?.trim() ? ` (${ref.patentNumber.trim()})` : ''}.`,
            ref.countryRegion?.trim() ? `${ref.countryRegion.trim()}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (type === 'Case') {
        return [
            `${title}${ref.caseNumber?.trim() ? `, ${ref.caseNumber.trim()}` : ''} (${year}).`,
            ref.court?.trim() ? `${ref.court.trim()}.` : '',
            ref.reporter?.trim() ? `${ref.reporter.trim()}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (type === 'ElectronicSource') {
        const version = ref.version?.trim() ? ` (Version ${ref.version.trim()})` : '';
        return [
            `${author} (${year}). ${title}${version} [Software/data set].`,
            ref.publisher?.trim() ? `${ref.publisher.trim()}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    if (['Film', 'SoundRecording', 'Performance', 'Art', 'Interview'].includes(type)) {
        const descriptor = type === 'Art' ? ref.medium?.trim() || 'Artwork' : type.replace(/([A-Z])/g, ' $1').trim();
        const source = ref.productionCompany?.trim() || ref.broadcaster?.trim() || ref.institution?.trim() || ref.theater?.trim() || ref.publisher?.trim() || '';
        return [
            `${author} (${year}). ${title} [${descriptor}].`,
            source ? `${source}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }

    // Build edition string: prefer editionFormatted (already has parens), else build from edition
    // Never use both — editionFormatted wins
    const editionStr = ref.editionFormatted?.trim()
        ? ref.editionFormatted.trim()
        : (ref.edition?.trim() ? `(${ref.edition.trim()} ed.)` : '');
    // cleanTitle: strip trailing editionStr (with or without trailing period) from title, in case it was baked in
    const rawTitleForClean = ref.title?.trim() || (lang === 'en' ? 'Untitled' : 'Sin título');
    const cleanTitle = stripEditionFromTitle(rawTitleForClean, editionStr, ref.edition || '');
    const publisher = ref.publisher?.trim() || '';
    if (type === 'InternetSite' || type === 'DocumentFromInternetSite') {
        const siteName = ref.siteName?.trim() || ref.journal?.trim() || publisher || '';
        return [
            `${author} (${year}). ${cleanTitle}${editionStr ? ' ' + editionStr : ''}.`,
            siteName && siteName.toLowerCase() !== author.toLowerCase() ? `${siteName}.` : '',
            url,
        ].filter(Boolean).join(' ').trim();
    }
    return [
        `${author} (${year}). ${cleanTitle}${editionStr ? ' ' + editionStr : ''}.`,
        publisher && publisher.toLowerCase() !== author.toLowerCase() ? `${publisher}.` : '',
        url,
    ].filter(Boolean).join(' ').trim();
}

function buildReferenceRuns(ref: ReferenceMetadata, lang: 'en' | 'es' = 'es'): (TextRun | ExternalHyperlink)[] {
    const author = truncateAuthors(ref, lang) || (lang === 'en' ? 'Unknown author' : 'Autor desconocido');
    const year = normalizeYear(ref.year, lang);
    const title = ref.title?.trim() || (lang === 'en' ? 'Untitled' : 'Sin título');
    const url = ref.doi ? `https://doi.org/${sanitizeDoi(ref.doi)}` : (ref.url?.trim() || '');
    const base = { font: 'Times New Roman' as const, size: 24 };
    const runs: (TextRun | ExternalHyperlink)[] = [new TextRun({ text: `${author} (${year}). `, ...base })];
    const type = normalizeSourceType(ref);

    if (type === 'JournalArticle' || type === 'ArticleInAPeriodical') {
        const journal = ref.journal?.trim() || ref.publisher?.trim() || '';
        const volume = ref.volume?.trim() || '';
        const issue = ref.issue?.trim() || '';
        const pages = ref.pages?.trim() || '';

        runs.push(new TextRun({ text: `${title}. `, ...base }));
        if (journal) {
            const journalText = volume ? `${journal}, ${volume}` : journal;
            runs.push(new TextRun({ text: journalText, ...base, italics: true }));
            if (issue) runs.push(new TextRun({ text: `(${issue})`, ...base }));
            if (pages) runs.push(new TextRun({ text: `, ${toEnDash(pages)}`, ...base }));
            runs.push(new TextRun({ text: '. ', ...base }));
        } else if (pages) {
            runs.push(new TextRun({ text: `${toEnDash(pages)}. `, ...base }));
        }
    } else if (type === 'BookSection') {
        const editor = ref.editor?.trim() || '';
        const bookTitle = ref.bookTitle?.trim() || '';
        const pages = ref.pages?.trim() || '';
        const publisher = ref.publisher?.trim() || '';
        runs.push(new TextRun({ text: `${title}. `, ...base }));
        if (editor) {
            const isPlural = ref.editorPlural ?? (splitAuthors(editor).length > 1);
            runs.push(new TextRun({ text: `In ${editor} (${isPlural ? 'Eds.' : 'Ed.'}), `, ...base }));
        }
        if (bookTitle) {
            runs.push(new TextRun({ text: bookTitle, ...base, italics: true }));
        }
        runs.push(new TextRun({ text: pages ? ` (pp. ${toEnDash(pages)}). ` : '. ', ...base }));
        if (publisher) {
            runs.push(new TextRun({ text: `${publisher}. `, ...base }));
        }
    } else if (type === 'ConferenceProceedings') {
        runs.push(new TextRun({ text: `${title}. `, ...base }));
        if (ref.conferenceName?.trim()) runs.push(new TextRun({ text: `${ref.conferenceName.trim()}. `, ...base, italics: true }));
        if (ref.publisher?.trim()) runs.push(new TextRun({ text: `${ref.publisher.trim()}. `, ...base }));
    } else if (type === 'Patent') {
        runs.push(new TextRun({ text: `${title}${ref.patentNumber?.trim() ? ` (${ref.patentNumber.trim()})` : ''}. `, ...base, italics: true }));
        if (ref.countryRegion?.trim()) runs.push(new TextRun({ text: `${ref.countryRegion.trim()}. `, ...base }));
    } else if (type === 'Case') {
        runs.length = 0;
        runs.push(new TextRun({ text: `${title}${ref.caseNumber?.trim() ? `, ${ref.caseNumber.trim()}` : ''} (${year}). `, ...base, italics: true }));
        if (ref.court?.trim()) runs.push(new TextRun({ text: `${ref.court.trim()}. `, ...base }));
        if (ref.reporter?.trim()) runs.push(new TextRun({ text: `${ref.reporter.trim()}. `, ...base }));
    } else if (type === 'ElectronicSource') {
        const version = ref.version?.trim() ? ` (Version ${ref.version.trim()})` : '';
        runs.push(new TextRun({ text: `${title}${version} [Software/data set]. `, ...base, italics: true }));
        if (ref.publisher?.trim()) runs.push(new TextRun({ text: `${ref.publisher.trim()}. `, ...base }));
    } else if (['Film', 'SoundRecording', 'Performance', 'Art', 'Interview'].includes(type)) {
        const descriptor = type === 'Art' ? ref.medium?.trim() || 'Artwork' : type.replace(/([A-Z])/g, ' $1').trim();
        const source = ref.productionCompany?.trim() || ref.broadcaster?.trim() || ref.institution?.trim() || ref.theater?.trim() || ref.publisher?.trim() || '';
        runs.push(new TextRun({ text: `${title} [${descriptor}]. `, ...base, italics: true }));
        if (source) runs.push(new TextRun({ text: `${source}. `, ...base }));
    } else {
        // Build edition string: prefer editionFormatted, else build from edition (never both)
        const editionStr = ref.editionFormatted?.trim()
            ? ref.editionFormatted.trim()
            : (ref.edition?.trim() ? `(${ref.edition.trim()} ed.)` : '');
        const rawTitleForClean = ref.title?.trim() || (lang === 'en' ? 'Untitled' : 'Sin título');
        const cleanTitle = stripEditionFromTitle(rawTitleForClean, editionStr, ref.edition || '');
        if (editionStr) {
            runs.push(new TextRun({ text: cleanTitle + ' ', ...base, italics: true }));
            runs.push(new TextRun({ text: `${editionStr}. `, ...base }));
        } else {
            runs.push(new TextRun({ text: `${cleanTitle}. `, ...base, italics: true }));
        }
        if (type === 'InternetSite' || type === 'DocumentFromInternetSite') {
            const siteName = ref.siteName?.trim() || ref.journal?.trim() || ref.publisher?.trim() || '';
            if (siteName && siteName.toLowerCase() !== author.toLowerCase()) runs.push(new TextRun({ text: `${siteName}. `, ...base }));
        } else {
            const pub = ref.publisher?.trim() || '';
            if (pub && pub.toLowerCase() !== author.toLowerCase()) {
                runs.push(new TextRun({ text: `${pub}. `, ...base }));
            }
        }
    }

    if (url) {
        runs.push(
            new ExternalHyperlink({
                link: url,
                children: [new TextRun({ text: url, ...base, style: 'Hyperlink' })],
            })
        );
    }

    return runs;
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

function looksLikeReport(_author: string, title: string, publisher: string, _url: string): boolean {
    const joined = `${title} ${publisher}`.toLocaleLowerCase();
    return /(report|informe|reporte|guideline|guidelines|standard|white paper|brief|assessment|policy|framework|bulletin|review)/i.test(joined);
}

function looksLikeWebsite(url: string, journal: string, volume: string, pages: string): boolean {
    return Boolean(url) && !journal && !volume && !pages;
}

function classifySpecializedReference(author: string, title: string, tail: string, _url: string): Partial<ReferenceMetadata> | null {
    const joined = `${author} ${title} ${tail}`.toLocaleLowerCase();

    const patentNumber = tail.match(/\b(?:U\.?S\.?\s*)?(?:patent\s*(?:no\.?|number)?\s*)?([A-Z]{0,4}\d{6,}[A-Z0-9]*)\b/i)?.[1] ?? '';
    if (/\bpatent|patente\b/i.test(joined) || patentNumber) {
        return {
            type: 'Patent',
            ...(patentNumber ? { patentNumber } : {}),
            countryRegion: /united states|u\.s\.|us\b/i.test(joined) ? 'United States' : '',
        };
    }

    if (/\bv\.| v |supreme court|court|tribunal|corte|sentencia|case no\.|caso\b/i.test(joined)) {
        const caseNumber = tail.match(/\b(?:No\.|No|Case No\.?|Caso)\s*([A-Z0-9.-]+)/i)?.[1] ?? '';
        const court = tail.match(/\b((?:Supreme Court|Court of [^.]+|Corte [^.]+|Tribunal [^.]+))\b/i)?.[1] ?? '';
        return { type: 'Case', ...(caseNumber ? { caseNumber } : {}), ...(court ? { court } : {}) };
    }

    if (/\bconference|proceedings|congreso|simposio|symposium|ponencia|actas\b/i.test(joined)) {
        const conferenceName = tail.match(/\b(?:In|En)\s+(.+?)(?:\.|,|$)/i)?.[1]?.trim() || tail.split(/\.\s+/)[0]?.trim() || '';
        return { type: 'ConferenceProceedings', ...(conferenceName ? { conferenceName: cleanTrailingPeriod(conferenceName) } : {}) };
    }

    if (/\bsoftware|computer software|repositorio|repository|github|dataset|data set|base de datos|version|versi[oó]n\b/i.test(joined)) {
        const version = tail.match(/\((?:Version|Versi[oó]n|v\.?)\s*([^)]+)\)/i)?.[1] ?? '';
        const titleVersion = title.match(/\((?:Version|Versi[oÃ³]n|v\.?)\s*([^)]+)\)/i)?.[1] ?? '';
        const detectedVersion = titleVersion || version;
        return { type: 'ElectronicSource', ...(detectedVersion ? { version: detectedVersion.trim() } : {}) };
    }

    if (/\bfilm|movie|motion picture|documentary|pel[ií]cula|documental\b/i.test(joined)) {
        const productionCompany = tail.split(/\.\s+/).map(cleanTrailingPeriod).filter(Boolean).at(-1) ?? '';
        return { type: 'Film', ...(productionCompany ? { productionCompany } : {}) };
    }

    if (/\bsong|album|podcast|sound recording|audio|canci[oó]n|grabaci[oó]n\b/i.test(joined)) {
        const albumTitle = tail.match(/\b(?:On|En)\s+(.+?)(?:\.|$)/i)?.[1]?.trim() ?? '';
        return { type: 'SoundRecording', ...(albumTitle ? { albumTitle: cleanTrailingPeriod(albumTitle) } : {}) };
    }

    if (/\bperformance|theater|theatre|obra de teatro|presentaci[oó]n\b/i.test(joined)) {
        const theater = tail.match(/\b(?:at|en)\s+(.+?)(?:\.|$)/i)?.[1]?.trim() ?? '';
        return { type: 'Performance', ...(theater ? { theater: cleanTrailingPeriod(theater) } : {}) };
    }

    if (/\bpainting|photograph|artwork|museum|museo|pintura|fotograf[ií]a|obra de arte\b/i.test(joined)) {
        const medium = title.match(/\[([^\]]+)\]/)?.[1] ?? tail.match(/\[([^\]]+)\]/)?.[1] ?? '';
        const institution = tail.split(/\.\s+/).map(cleanTrailingPeriod).filter(Boolean).at(-1) ?? '';
        return { type: 'Art', ...(medium ? { medium } : {}), ...(institution ? { institution } : {}) };
    }

    if (/\binterview|entrevista\b/i.test(joined)) {
        return { type: 'Interview', authorRole: 'Interviewee' };
    }

    if (/\b(thesis|dissertation|tesis|disertaci[oó]n)\b/i.test(joined)) {
        const thesisType = tail.match(/\[([^\]]*(?:thesis|dissertation|tesis|disertaci[oó]n)[^\]]*)\]/i)?.[1] ?? '';
        const institution = tail.split(/\.\s+/).map(cleanTrailingPeriod).filter(Boolean).at(-1) ?? '';
        return { type: 'Report', ...(thesisType ? { thesisType } : {}), ...(institution ? { institution } : {}) };
    }

    return null;
}

function parseJournalTail(tail: string): Pick<ReferenceMetadata, 'journal' | 'volume' | 'issue' | 'pages'> | null {
    const normalizedTail = cleanTrailingPeriod(tail);
    const articleMatch = normalizedTail.match(/^(.+?)(?:,\s*(\d+))?(?:\(([^)]+)\))?(?:,\s*([A-Z]?\d+(?:\s*[-–]\s*[A-Z]?\d+)?))?$/);
    if (!articleMatch) return null;

    const journal = cleanTrailingPeriod(articleMatch[1] ?? '');
    const volume = cleanTrailingPeriod(articleMatch[2] ?? '');
    const issue = cleanTrailingPeriod(articleMatch[3] ?? '');
    const pages = cleanTrailingPeriod(articleMatch[4] ?? '');

    if (!journal) return null;
    if (!volume && !issue && !pages) return null;

    return { journal, volume, issue, pages };
}

function parseBookSectionTail(tail: string): Pick<ReferenceMetadata, 'publisher' | 'pages' | 'editor' | 'bookTitle'> | null {
    if (!/^In\s+/i.test(tail)) return null;

    const pages = tail.match(/\(pp?\.\s*([^)]+)\)/i)?.[1]?.trim() ?? '';
    const publisher = cleanTrailingPeriod(tail.split(/\.\s+/).at(-1) ?? '');

    if (!publisher) return null;

    // Extract editor name(s): between "In " and "(Ed.)" or "(Eds.)"
    const editorMatch = tail.match(/^In\s+(.+?)\s+\(Eds?\.\)/i);
    const editor = editorMatch ? editorMatch[1].trim() : '';

    // Extract book title: between "(Ed.)," or "(Eds.)," and the next "(" (pp. / page marker)
    const bookTitleMatch = tail.match(/\(Eds?\.\),\s*([^(]+?)\s*(?:\(|$)/i);
    const bookTitle = bookTitleMatch ? bookTitleMatch[1].trim().replace(/[.,*]+$/, '') : '';

    return {
        publisher,
        pages,
        ...(editor ? { editor } : {}),
        ...(bookTitle ? { bookTitle } : {}),
    };
}

/** Extrae autor, año, título y editorial de un texto de referencia en formato APA 7. */
export function parseReferenceText(text: string): ReferenceMetadata {
    const clean = text.replace(/\*([^*]+)\*/g, '$1').trim(); // quitar markdown *cursiva*

    // Extraer URL primero (puede estar en cualquier posición al final)
    const urlMatch = clean.match(/(https?:\/\/\S+)/);
    const url = urlMatch ? urlMatch[1].replace(/\.?$/, '') : '';
    const doi = getDoiFromReferenceText(clean);
    const withoutUrl = clean.replace(/\s*https?:\/\/\S+/g, '').trim();

    const articlePattern = withoutUrl.match(/^(.+?)\(((?:s[./]?f\.?(?:-[a-z])?|n[./]?d\.?(?:-[a-z])?)|\d{4}\s*[a-z]?(?:,\s*[^)]+)?)\)\.\s*(.+?)\.\s*(.+)$/i);
    if (articlePattern) {
        const author = cleanAuthorSegment(articlePattern[1]);
        const year = articlePattern[2].trim();
        const title = cleanTrailingPeriod(articlePattern[3]);
        const tail = cleanTrailingPeriod(articlePattern[4]);
        const journalTail = parseJournalTail(tail);
        const bookSectionTail = parseBookSectionTail(tail);
        const specialized = classifySpecializedReference(author, title, tail, url);

        if (specialized) {
            const segments = tail.split(/\.\s+/).map(cleanTrailingPeriod).filter(Boolean);
            return {
                ...specialized,
                author,
                year,
                title,
                publisher: segments.at(-1) ?? '',
                url,
                doi,
            };
        }

        if (journalTail) {
            return {
                type: 'JournalArticle',
                author,
                year,
                title,
                journal: journalTail.journal,
                volume: journalTail.volume,
                issue: journalTail.issue,
                pages: journalTail.pages,
                url,
                doi,
            };
        }

        if (bookSectionTail) {
            return {
                type: 'BookSection',
                author,
                year,
                title,
                editor: bookSectionTail.editor,
                bookTitle: bookSectionTail.bookTitle,
                publisher: bookSectionTail.publisher,
                pages: bookSectionTail.pages,
                url,
                doi,
            };
        }

        const segments = tail.split(/\.\s+/).map(cleanTrailingPeriod).filter(Boolean);
        const publisher = segments[0] ?? '';

        if (looksLikeReport(author, title, publisher, url)) {
            return {
                type: 'Report',
                author,
                year,
                title,
                publisher,
                url,
                doi,
            };
        }

        if (looksLikeWebsite(url, '', '', '')) {
            return {
                type: 'InternetSite',
                author,
                year,
                title,
                publisher,
                url,
                doi,
            };
        }
    }

    // Patrón: "Autor, A. B. (Año). Título. Editorial."
    const m = withoutUrl.match(/^(.+?)\(((?:s[./]?f\.?(?:-[a-z])?|n[./]?d\.?(?:-[a-z])?)|\d{4}\s*[a-z]?(?:,\s*[^)]+)?)\)\.\s*(.+?)\s*\.\s*([^\.]+)\.?\s*$/i);
    if (m) {
        const author = cleanAuthorSegment(m[1]);
        const year = m[2].trim();
        const title = cleanTrailingPeriod(m[3]);
        const publisher = cleanTrailingPeriod(m[4]);
        const specialized = classifySpecializedReference(author, title, publisher, url);
        if (specialized) {
            return {
                ...specialized,
                author,
                year,
                title,
                publisher,
                url,
                doi,
            };
        }
        const type = looksLikeReport(author, title, publisher, url) ? 'Report' : looksLikeWebsite(url, '', '', '') ? 'InternetSite' : 'Book';
        return {
            type,
            author,
            year,
            title,
            publisher,
            url,
            doi,
        };
    }

    // Fallback: al menos extraer autor y año
    const m2 = withoutUrl.match(/^(.+?)\(((?:s[./]?f\.?(?:-[a-z])?|n[./]?d\.?(?:-[a-z])?)|\d{4}\s*[a-z]?(?:,\s*[^)]+)?)\)\.\s*(.+)/i);
    if (m2) {
        const author = cleanAuthorSegment(m2[1]);
        const year = m2[2].trim();
        const title = cleanTrailingPeriod(m2[3]);
        const specialized = classifySpecializedReference(author, title, '', url);
        if (specialized) {
            return {
                ...specialized,
                author,
                year,
                title,
                publisher: '',
                url,
                doi,
            };
        }
        const type = looksLikeWebsite(url, '', '', '') ? 'InternetSite' : looksLikeReport(author, title, '', url) ? 'Report' : 'Book';
        return {
            type,
            author,
            year,
            title,
            publisher: '',
            url,
            doi,
        };
    }

    return { type: looksLikeWebsite(url, '', '', '') ? 'InternetSite' : 'Book', author: '', year: 'n.d.', title: clean.slice(0, 200), publisher: '', url, doi };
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
function parseCitationRuns(
    text: string,
    tagMap: Map<string, string>,  // "García_2023" → "Ref1"
    runProps: { font: string; size: number; bold?: boolean; italics?: boolean; color?: string }
): (TextRun | SimpleField)[] {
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
        // CITATION Ref1 \l 1033 \m Ref2 \m Ref3 …
        return ` CITATION ${tags[0]} \\l ${WORD_CITATION_LCID} ${tags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ';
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

    // Patrón 2 — Cita narrativa: García (2023) / García et al. (2023) / García & López (2023) / García (2023, 2024)
    // Excluye palabras comunes que no son apellidos: Table, Figure, etc.
    const EXCL = /^(?:Table|Figure|Fig|Section|Chapter|Appendix|Eq|Equation|Note|Box)\b/i;
    // Word pattern: uppercase-start OR camelCase (eCommerce, iPhone) OR connector words. Added / for institutional names.
    const NARR_RE = /(["“”]?(?:[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|[a-záúñ][A-Za-zÁ-ÚÑá-úñ’’./-]*[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|de|del|de la|de las|de los|van|von|da|do|dos|la|las|los|y|&|et al\.)+(?:(?:\s+|\s+-\s+)(?:[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|[a-záúñ][A-Za-zÁ-ÚÑá-úñ’’./-]*[A-ZÁ-ÚÑ][A-Za-zÁ-ÚÑá-úñ’’./-]*|de|del|de la|de las|de los|van|von|da|do|dos|la|las|los|y|&|et al\.))*["“”]?)\s+(\((?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)[^)]*\))/g;
    while ((m = NARR_RE.exec(text)) !== null) {
        if (EXCL.test(m[1])) continue;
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
                instr: ` CITATION ${resolvedTags[0]} \\l ${WORD_CITATION_LCID} \\n ${resolvedTags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ',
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
                instr: ` CITATION ${resolvedTags[0]} \\l ${WORD_CITATION_LCID} \\n ${resolvedTags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ',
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
function parseMarkdownAndCitationRuns(
    text: string,
    tagMap: Map<string, string>,
    baseRunProps: { font: string; size: number; bold?: boolean; italics?: boolean; color?: string }
): (TextRun | SimpleField)[] {
    const result: (TextRun | SimpleField)[] = [];
    const regex = /\*\*([^*]+)\*\*|\*([^*\n]+)\*|\^([^^]+)\^/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        if (match.index > last) {
            result.push(...parseCitationRuns(text.slice(last, match.index), tagMap, baseRunProps));
        }
        if (match[1] !== undefined) {
            // **bold**
            result.push(...parseCitationRuns(match[1], tagMap, { ...baseRunProps, bold: true }));
        } else if (match[2] !== undefined) {
            // *italic*
            result.push(...parseCitationRuns(match[2], tagMap, { ...baseRunProps, italics: true }));
        } else if (match[3] !== undefined) {
            // ^superscript^
            result.push(new TextRun({ text: match[3], ...baseRunProps, superScript: true }));
        }
        last = match.index + match[0].length;
    }
    if (last < text.length) {
        result.push(...parseCitationRuns(text.slice(last), tagMap, baseRunProps));
    }
    return result.length > 0 ? result : [new TextRun({ text, ...baseRunProps })];
}

function toRoman(value: number): string {
    const numerals: Array<[number, string]> = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let remaining = Math.max(1, Math.trunc(value));
    let result = '';
    for (const [amount, numeral] of numerals) {
        while (remaining >= amount) {
            result += numeral;
            remaining -= amount;
        }
    }
    return result;
}

function buildTableBlock(block: any, tableIndex: number, tagMap: Map<string, string>, lang: 'en' | 'es' = 'es', citationStyle: CitationStyle = 'apa7'): any[] {
    const text = block.text || '';
    const m = block.metadata || {};
    const isIeee = citationStyle === 'ieee';
    const runSize = isIeee ? 16 : 24;
    const paragraphSpacing = isIeee
        ? { line: 240, lineRule: 'auto' as const, before: 0, after: 0 }
        : { line: 480, lineRule: 'auto' as const, before: 0, after: 0 };

    const splitPipeCells = (line: string): string[] => {
        const trimmed = line.trim();
        if (!trimmed.includes('|')) return [];
        const normalized = trimmed.replace(/^\|/, '').replace(/\|$/, '');
        return normalized.split('|').map(cell => cell.trim()).filter(Boolean);
    };

    const isSeparatorCell = (cell: string): boolean => {
        const trimmed = cell.trim();
        if (!trimmed) return false;
        const withoutColons = trimmed.replace(/:/g, '');
        return withoutColons.length >= 3 && [...withoutColons].every(ch => ch === '-');
    };

    const parsePipeTableRows = (input: string): string[][] | null => {
        const lines = input
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0 && line.includes('|'));

        if (lines.length >= 2) {
            const header = splitPipeCells(lines[0]);
            const separatorIndex = lines.findIndex((line, index) => {
                if (index === 0) return false;
                const cells = splitPipeCells(line);
                if (cells.length === 0) return false;
                return cells.every(isSeparatorCell);
            });

            if (header.length >= 2 && separatorIndex > 0) {
                const parsedRows = lines
                    .slice(separatorIndex + 1)
                    .map(splitPipeCells)
                    .filter(row => row.length >= header.length)
                    .map(row => row.slice(0, header.length));

                if (parsedRows.length > 0) {
                    return [header, ...parsedRows];
                }
            }
        }

        const compactTokens = input.split('|').map(token => token.trim()).filter(Boolean);
        const firstSeparatorIndex = compactTokens.findIndex(isSeparatorCell);
        if (firstSeparatorIndex <= 1) return null;

        const header = compactTokens.slice(0, firstSeparatorIndex);
        let cursor = firstSeparatorIndex;
        while (cursor < compactTokens.length && isSeparatorCell(compactTokens[cursor])) cursor++;

        const dataTokens = compactTokens.slice(cursor);
        if (header.length < 2 || dataTokens.length < header.length) return null;

        const parsedRows: string[][] = [header];
        for (let i = 0; i + header.length <= dataTokens.length; i += header.length) {
            parsedRows.push(dataTokens.slice(i, i + header.length));
        }

        return parsedRows.length > 1 ? parsedRows : null;
    };

    const rows = parsePipeTableRows(text) ?? [];

    if (rows.length === 0) return [new Paragraph({ children: [new TextRun({ text: "Error: Tabla vacía", font: "Times New Roman" })] })];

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

    const elementRows = rows.map((rowCells: string[], rowIndex: number) => {
        const isHeader = rowIndex === 0;
        return new TableRow({
                tableHeader: isHeader,
                children: rowCells.map((cell: string, cellIndex: number) => {
                    const alignment = isNumericCol[cellIndex]
                        ? AlignmentType.RIGHT
                        : cellIndex === 0 ? AlignmentType.LEFT : AlignmentType.CENTER;
                    return new TableCell({
                        children: [
                            new Paragraph({
                                children: parseMarkdownAndCitationRuns(cell, tagMap, { font: 'Times New Roman', size: runSize, bold: isHeader }),
                                alignment,
                                spacing: paragraphSpacing,
                            })
                        ],
                        margins: { top: 60, bottom: 60, left: 90, right: 90 },
                        verticalAlign: VerticalAlign.TOP,
                        borders: isHeader
                            ? { top: { style: BorderStyle.SINGLE, size: 1, color: "000000" }, bottom: { style: BorderStyle.SINGLE, size: 1, color: "000000" }, left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE } }
                            : rowIndex === rows.length - 1
                                ? { bottom: { style: BorderStyle.SINGLE, size: 1, color: "000000" }, top: { style: BorderStyle.NONE }, left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE } }
                                : { top: { style: BorderStyle.NONE }, bottom: { style: BorderStyle.NONE }, left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE } },
                    });
                })
            });
    });

    const docxTable = new Table({
        rows: elementRows,
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
            top: { style: BorderStyle.NONE },
            bottom: { style: BorderStyle.NONE },
            left: { style: BorderStyle.NONE },
            right: { style: BorderStyle.NONE },
            insideVertical: { style: BorderStyle.NONE },
            insideHorizontal: { style: BorderStyle.NONE },
        },
    });

    const docxContent = [];
    if (m.title) {
        const cleanTitle = m.title.replace(/^(Tabla|Table)\s+\d+[\.:]?\s*/i, '').trim();
        if (isIeee) {
            docxContent.push(new Paragraph({ style: 'Caption', children: [new TextRun({ text: `TABLE ${toRoman(tableIndex)}`, font: 'Times New Roman', size: runSize, bold: true })], spacing: paragraphSpacing, alignment: AlignmentType.CENTER }));
            docxContent.push(new Paragraph({ children: [new TextRun({ text: cleanTitle.toUpperCase(), font: 'Times New Roman', size: runSize })], spacing: paragraphSpacing, alignment: AlignmentType.CENTER }));
        } else {
            const tableLabel = `${lang === 'en' ? 'Table' : 'Tabla'} ${tableIndex}`;
            const tableEntry = cleanTitle ? `${tableLabel}. ${cleanTitle}` : tableLabel;
            docxContent.push(new Paragraph({
                style: 'Caption',
                children: [
                    buildTcField(tableEntry, 'T'),
                    new TextRun({ text: tableLabel, font: 'Times New Roman', size: 24, bold: true }),
                ],
                spacing: paragraphSpacing,
                alignment: AlignmentType.LEFT,
            }));
            docxContent.push(new Paragraph({ children: [new TextRun({ text: cleanTitle, font: 'Times New Roman', size: 24, italics: true })], spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
        }
    }
    docxContent.push(docxTable);
    if (m.note) {
        // Note below table — strip markdown asterisks (present when loaded from .docx without auto-structure)
        const noteText = String(m.note).replace(/\*\*/g, '').replace(/\*/g, '').replace(/^(Nota|Note)\.\s*/i, '');
        const noteLabel = isIeee ? 'Note: ' : (lang === 'en' ? 'Note. ' : 'Nota. ');
        const noteRuns = [
            new TextRun({ text: noteLabel, font: 'Times New Roman', size: runSize, italics: !isIeee }),
            ...parseCitationRuns(noteText, tagMap, { font: 'Times New Roman', size: runSize }),
        ];
        docxContent.push(new Paragraph({ children: noteRuns, spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
    }
    // Notas específicas con superíndice (APA 7 §7.14): metadata.specificNotes = [{sup:'a', text:'...'}]
    if (Array.isArray(m.specificNotes)) {
        for (const sn of m.specificNotes as Array<{ sup: string; text: string }>) {
            const snRuns = [
                new TextRun({ text: sn.sup, font: 'Times New Roman', size: runSize, superScript: true, italics: !isIeee }),
                new TextRun({ text: ' ', font: 'Times New Roman', size: runSize }),
                ...parseCitationRuns(String(sn.text ?? ''), tagMap, { font: 'Times New Roman', size: runSize }),
            ];
            docxContent.push(new Paragraph({ children: snRuns, spacing: paragraphSpacing, alignment: AlignmentType.LEFT }));
        }
    }

    return docxContent;
}

async function buildFigureBlock(block: any, figureIndex: number, tagMap: Map<string, string> = new Map(), lang: 'en' | 'es' = 'es', citationStyle: CitationStyle = 'apa7'): Promise<any[]> {
    const m = block.metadata || {};
    const docxContent = [];
    const isIeee = citationStyle === 'ieee';
    const runSize = isIeee ? 20 : 24;
    const paragraphSpacing = isIeee
        ? { line: 240, lineRule: 'auto' as const, before: 0, after: 0 }
        : { line: 480, lineRule: 'auto' as const, before: 0, after: 0 };

    if (m.title && !isIeee) {
        // APA 7: número en negrita en su propio párrafo (Caption), título en itálicas en el siguiente párrafo.
        // Igual que tablas: dos párrafos separados, título en title case.
        const titleMinor = new Set(['a','an','the','and','but','or','nor','for','so','yet','as','at','by','in','of','on','to','up','via','per']);
        const _apaTitleCase = (str: string) => str.replace(/\S+/g, (word, offset) => {
            const clean = word.replace(/[^a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]/g, '');
            if (offset === 0 || !titleMinor.has(clean.toLowerCase())) return word.charAt(0).toUpperCase() + word.slice(1);
            return word.toLowerCase();
        });
        const cleanTitle = m.title.replace(/^(Figura|Figure)\s+\d+[\.:]?\s*/i, '').trim();
        const figureLabel = `${lang === 'en' ? 'Figure' : 'Figura'} ${figureIndex}`;
        const figureEntry = cleanTitle ? `${figureLabel}. ${cleanTitle}` : figureLabel;
        docxContent.push(new Paragraph({
            style: 'Caption',
            children: [
                buildTcField(figureEntry, 'F'),
                new TextRun({ text: figureLabel, font: 'Times New Roman', size: 24, bold: true }),
            ],
            spacing: paragraphSpacing,
            alignment: AlignmentType.LEFT,
        }));
        docxContent.push(new Paragraph({
            children: [new TextRun({ text: cleanTitle, font: 'Times New Roman', size: 24, italics: true })],
            spacing: paragraphSpacing,
            alignment: AlignmentType.LEFT,
        }));
    }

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
            const MAX_W = 624; // 6.5in × 96dpi — ancho máximo APA en página carta con márgenes 1in (igual que canvas)
            const MAX_H = 816; // ~8.5in × 96dpi — alto máximo (página carta menos márgenes)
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
    } else {
        docxContent.push(new Paragraph({
            children: [new TextRun({ text: "[Imagen no extraída]", font: "Times New Roman", size: 24, color: "FF0000" })],
            alignment: AlignmentType.CENTER,
            spacing: paragraphSpacing,
        }));
    }

    if (m.title && isIeee) {
        const cleanTitle = m.title.replace(/^(Figura|Figure|Fig\.)\s+\d+[\.:]?\s*/i, '').trim();
        docxContent.push(new Paragraph({
            style: 'Caption',
            children: [new TextRun({ text: `Fig. ${figureIndex}. ${cleanTitle}`, font: 'Times New Roman', size: runSize })],
            spacing: paragraphSpacing,
            alignment: AlignmentType.CENTER,
        }));
    }

    if (m.note) {
        const figNoteText = String(m.note).replace(/\*\*/g, '').replace(/\*/g, '').replace(/^(Nota|Note)\.\s*/i, '');
        const noteRuns = [
            new TextRun({ text: isIeee ? 'Note: ' : (lang === 'en' ? 'Note. ' : 'Nota. '), font: 'Times New Roman', size: runSize, italics: !isIeee }),
            ...parseCitationRuns(figNoteText, tagMap, { font: 'Times New Roman', size: runSize }),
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

/**
 * Builds the Word TOC field XML wrapped in a w:sdt with docPartGallery="Table of Contents".
 * The SDT is what makes Word show the floating "Actualizar tabla de contenido" button.
 * dirty="true" causes Word to prompt an update on first open.
 */
function buildTocFieldXml(docLang: 'es' | 'en'): string {
    const tocTitle = docLang === 'es' ? 'Tabla de contenido' : 'Table of Contents';
    const displayText = docLang === 'es'
        ? 'Haga clic derecho y seleccione &quot;Actualizar campo&quot; para ver el indice.'
        : 'Right-click and select &quot;Update Field&quot; to populate the table of contents.';
    // Estilos localizados: Word español usa TtuloTDC/TDC1, inglés usa TOCHeading/TOC1
    const tocHeadingStyle = docLang === 'es' ? 'TtuloTDC' : 'TOCHeading';
    const toc1Style = docLang === 'es' ? 'TDC1' : 'TOC1';
    const langVal = docLang === 'es' ? 'es-MX' : 'en-US';
    // w:sdt con docPartGallery: Word muestra el control TOC con botón "Actualizar".
    // sdtEndPr con formato explícito y w:rPr con idioma en sdtPr son necesarios para que
    // Word reconozca el SDT como TOC nativo (replicado del XML que Word genera al insertar TOC).
    return [
        '<w:sdt>',
        '<w:sdtPr>',
        `<w:rPr><w:lang w:val="${langVal}"/></w:rPr>`,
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
        `<w:r><w:rPr><w:b/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>${tocTitle}</w:t></w:r>`,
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
        `<w:r><w:t xml:space="preserve">${displayText}</w:t></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>',
        '</w:p>',
        '</w:sdtContent>',
        '</w:sdt>',
    ].join('');
}

/**
 * Builds the Word TOF (Table of Figures) field XML wrapped in a w:sdt with docPartGallery="Table of Figures".
 * Uses TOC \c "Figura" / TOC \c "Figure" to collect Caption-style paragraphs.
 */
function buildCaptionTocFieldXml(docLang: 'es' | 'en', kind: 'figures' | 'tables'): string {
    const isFigures = kind === 'figures';
    const title = docLang === 'es'
        ? (isFigures ? 'Tabla de ilustraciones' : 'Lista de cuadros')
        : (isFigures ? 'Table of Figures' : 'List of Tables');
    const tcFieldId = isFigures ? 'F' : 'T';
    const displayText = docLang === 'es'
        ? `Haga clic derecho y seleccione &quot;Actualizar campo&quot; para ver ${isFigures ? 'la tabla de ilustraciones' : 'la lista de cuadros'}.`
        : `Right-click and select &quot;Update Field&quot; to populate the ${isFigures ? 'table of figures' : 'list of tables'}.`;
    const tocHeadingStyle = docLang === 'es' ? 'TtuloTDC' : 'TOCHeading';
    const toc1Style = docLang === 'es' ? 'TDC1' : 'TOC1';
    const langVal = docLang === 'es' ? 'es-MX' : 'en-US';
    return [
        '<w:sdt>',
        '<w:sdtPr>',
        `<w:rPr><w:lang w:val="${langVal}"/></w:rPr>`,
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
        `<w:r><w:rPr><w:b/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>${title}</w:t></w:r>`,
        '</w:p>',
        '<w:p>',
        '<w:pPr>',
        `<w:pStyle w:val="${toc1Style}"/>`,
        '<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>',
        '</w:pPr>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>',
        `<w:r><w:rPr><w:noProof/></w:rPr><w:instrText xml:space="preserve"> TOC \\f ${tcFieldId} \\h \\z </w:instrText></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>',
        `<w:r><w:t xml:space="preserve">${displayText}</w:t></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>',
        '</w:p>',
        '</w:sdtContent>',
        '</w:sdt>',
    ].join('');
}

function buildTofFieldXml(docLang: 'es' | 'en'): string {
    return buildCaptionTocFieldXml(docLang, 'figures');
}

function buildTotFieldXml(docLang: 'es' | 'en'): string {
    return buildCaptionTocFieldXml(docLang, 'tables');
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
    const headingMatch = docXml.match(/<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Heading1"\s*\/>(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/);
    let nextXml = docXml;
    if (headingMatch?.index && headingMatch.index > 0 && !nextXml.includes('<w:cols w:num="1"/>')) {
        const oneColumnSectionBreak = [
            '<w:p>',
            '<w:pPr>',
            '<w:sectPr>',
            '<w:type w:val="continuous"/>',
            '<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>',
            '<w:pgMar w:top="1in" w:right="1in" w:bottom="1in" w:left="1in" w:header="708" w:footer="708" w:gutter="0"/>',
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
    const text = typeof block?.text === 'string' ? block.text : '';
    const textMatch = text.match(/^\s*\[(\d+)\]\s*/);
    const textNumber = textMatch ? Number(textMatch[1]) : NaN;
    const metadataNumber = Number(block?.metadata?.ieeeNumber);
    const value = Number.isFinite(textNumber) && textNumber > 0 ? textNumber : metadataNumber;
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : Number.MAX_SAFE_INTEGER;
}

export async function generateDocxBuffer(
    blocks: any[],
    docComments?: Array<{ text: string; blockIndices: number[]; selection: string; author?: string; date?: string }>,
    options: { citationStyle?: CitationStyle; apaPaperType?: ApaPaperType } = {},
): Promise<Buffer> {
    const citationStyle = normalizeCitationStyle(options.citationStyle);
    const apaPaperType = normalizeApaPaperType(options.apaPaperType);
    const citationStyleProfile = getCitationStyleProfile(citationStyle);
    const isIeee = citationStyle === 'ieee';
    const bodyRunSize = isIeee ? 20 : 24;
    const bodySpacing = isIeee
        ? { line: 240, lineRule: 'auto' as const, before: 0, after: 0 }
        : { line: 480, lineRule: 'auto' as const, before: 0, after: 0 };
    blocks = citationStyle === 'ieee'
        ? applyIeeeReferenceNumbering(blocks, citationStyle)
        : applyApaReferenceYearSuffixes(normalizeApaLayoutBlocks(blocks, citationStyle));
    const docLang = detectDocLang(blocks);
    const titlePageBlock = blocks.find((b: any) => b.type === 'TitlePage');
    const runningHead = citationStyle === 'apa7' && apaPaperType === 'professional'
        ? (titlePageBlock?.metadata?.runningHead?.trim() || titlePageBlock?.metadata?.title?.trim() || '').toUpperCase().slice(0, 50)
        : '';
    const firstReferenceIndex = blocks.findIndex((b: any) => b.type === 'Reference');
    let referenceSectionStartIndex = -1;
    let tableCount = 0;
    let figureCount = 0;
    // Equation blocks: collected during block rendering for OMML post-processing
    const equationBlocks: Array<{ index: number; latex: string; number?: number | null }> = [];

    if (firstReferenceIndex > 0) {
        for (let index = firstReferenceIndex - 1; index >= 0; index--) {
            const block = blocks[index];
            if (isReferenceHeadingBlock(block)) {
                referenceSectionStartIndex = index;
                break;
            }
            if (!isEmptyParagraphBlock(block)) {
                break;
            }
        }
    }

    // Extract references: prefer metadata; fall back to parsing the text string
    const referenceBlocks = blocks.filter((b: any) => b.type === 'Reference');
    log(`[docxGenerator] Total blocks: ${blocks.length}, Reference blocks: ${referenceBlocks.length}`);
    if (referenceBlocks.length > 0) {
        log('[docxGenerator] First ref block:', JSON.stringify(referenceBlocks[0]).slice(0, 200));
    }

    const referenceBlocksForExport = citationStyle === 'ieee'
        ? [...referenceBlocks].sort((a, b) => getIeeeReferenceNumberForExport(a) - getIeeeReferenceNumberForExport(b))
        : referenceBlocks;

    const normalizedReferences = referenceBlocksForExport
        .filter((b: any) => b.metadata || b.text)
        .map((b: any) => resolveReferenceMetadata(b))
        .map((ref: ReferenceMetadata) => ({ ...ref, type: normalizeSourceType(ref), year: normalizeYear(ref.year, docLang) }));

    const references = citationStyle === 'ieee'
        ? [...normalizedReferences]
        : [...normalizedReferences].sort((a, b) => getReferenceSortKey(a).localeCompare(getReferenceSortKey(b)));

    // APA 7: mismo autor + mismo año → añadir sufijos (2023a, 2023b, …)
    const refsWithSuffixes = (() => {
        if (citationStyle !== 'apa7') return references.map(ref => ({ ...ref }));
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

    const sortedReferenceBlocks = refsWithSuffixes.map((ref, index) => ({
        type: 'Reference',
        metadata: ref,
        text: citationStyle === 'ieee'
            ? formatIeeeReferenceText(referenceBlocksForExport[index] ?? { metadata: ref }, getIeeeReferenceNumberForExport(referenceBlocksForExport[index] ?? { metadata: ref }))
            : buildReferencePlainText(ref, docLang),
    }));

    const hasReferences = sortedReferenceBlocks.length > 0;

    // Extraer bloque HeaderImage (no va al cuerpo del documento)
    const headerImageBlock = blocks.find((b: any) => b.type === 'HeaderImage');

    const contentBlocksWithoutTitle = hasReferences
        ? blocks.filter((block: any, index: number) => {
            if (!isIeee && isApaLayoutSuppressed(block)) return false;
            if (block.type === 'Reference') return false;
            if (block.type === 'HeaderImage') return false;
            if (block.type === 'TitlePage') return false;
            if (index === referenceSectionStartIndex && isReferenceHeadingBlock(block)) return false;
            if (referenceSectionStartIndex !== -1 && index > referenceSectionStartIndex && index < firstReferenceIndex && isEmptyParagraphBlock(block)) {
                return false;
            }
            return true;
        }).map((block: any) => ({ ...block, __originalIndex: blocks.indexOf(block) }))
        : blocks.filter((b: any) => (isIeee || !isApaLayoutSuppressed(b)) && b.type !== 'HeaderImage' && b.type !== 'TitlePage').map((block: any) => ({ ...block, __originalIndex: blocks.indexOf(block) }));

    const contentBlocks = titlePageBlock
        ? [{ ...titlePageBlock, __originalIndex: blocks.indexOf(titlePageBlock) }, ...contentBlocksWithoutTitle]
        : contentBlocksWithoutTitle;

    const originalRefHeading = blocks.find(isReferenceHeadingBlock);
    const refHeadingText = citationStyle === 'ieee'
        ? citationStyleProfile.referenceHeading
        : ((typeof originalRefHeading?.text === 'string' && originalRefHeading.text.trim()) || (docLang === 'en' ? 'References' : 'Referencias'));

    const documentBlocks = hasReferences
        ? [
            ...contentBlocks,
            { type: 'Heading1', text: refHeadingText, __generatedReferenceHeading: true },
            ...sortedReferenceBlocks,
        ]
        : contentBlocks;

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

    // Build citation tag map: "LastName_Year" → "Ref1", also "LastName" → "Ref1" as fallback
    // Uses refsWithSuffixes so that same-author/same-year entries resolve correctly (e.g. 2023a, 2023b)
    const tagMap = new Map<string, string>();
    refsWithSuffixes.forEach((ref, i) => {
        const tag = `Ref${i + 1}`;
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
    const APA_HEADING_RUN = { font: 'Times New Roman', size: bodyRunSize, color: '000000' };

    // Pre-resolve figure blocks (async) before building the Document synchronously
    const resolvedFigureBlocks = new Map<number, any[]>();
    for (let i = 0; i < documentBlocks.length; i++) {
        const b = documentBlocks[i];
        if (b.type === 'Figure') {
            figureCount++;
            resolvedFigureBlocks.set(i, await buildFigureBlock(b, figureCount, tagMap, docLang, citationStyle));
        }
    }
    figureCount = 0; // reset for the flatMap pass below

    const doc = new Document({
        ...(wordCommentDefs.length > 0 ? {
            comments: {
                children: wordCommentDefs.map(cd => ({
                    id: cd.id,
                    author: cd.author,
                    date: cd.date,
                    children: [new Paragraph({ children: [new TextRun({ text: cd.text, font: 'Times New Roman', size: 24 })] })],
                })),
            },
        } : {}),
        styles: {
            default: {
                // Estilo Normal del documento: 12pt TNR para todos los runs sin formato explícito,
                // incluidos los campos CITATION (SimpleField) que no aceptan runProps propios.
                document: {
                    run: { font: 'Times New Roman', size: bodyRunSize, color: '000000' },
                    paragraph: { spacing: bodySpacing },
                },
                heading1: {
                    run: { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: isIeee ? AlignmentType.LEFT : AlignmentType.CENTER },
                },
                heading2: {
                    run: { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading3: {
                    run: { ...APA_HEADING_RUN, bold: true, italics: !isIeee },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading4: {
                    run: { ...APA_HEADING_RUN, bold: true },
                    paragraph: { spacing: APA_HEADING_SPACING, alignment: AlignmentType.LEFT },
                },
                heading5: {
                    run: { ...APA_HEADING_RUN, bold: true, italics: !isIeee },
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
                    run: { font: 'Times New Roman', size: 24 },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        alignment: AlignmentType.LEFT,
                    },
                },
                // Estilos TOC para Word en inglés (TOC1/2/3) y español (TDC1/2/3 = Tabla De Contenido).
                // Word busca por styleId; definir ambos garantiza compatibilidad con cualquier instalación.
                ...(['TOC1', 'TDC1'] as const).map((id, i) => ({
                    id,
                    name: i === 0 ? 'toc 1' : 'TDC1',
                    basedOn: 'Normal',
                    quickFormat: true,
                    run: { font: 'Times New Roman', size: 24 },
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
                    run: { font: 'Times New Roman', size: 24 },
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
                    run: { font: 'Times New Roman', size: 24 },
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
                    run: { font: 'Times New Roman', size: 24, bold: true },
                    paragraph: {
                        spacing: { line: 480, lineRule: 'auto' as const, before: 0, after: 0 },
                        alignment: AlignmentType.CENTER,
                    },
                })),
            ],
        },
        sections: [{
            headers: (() => {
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
                            leftChildren.push(new ImageRun({ data: imgBuffer, transformation: { width: imgW, height: imgH }, type: imgType }));
                        } catch (e) {
                            console.error('[docxGenerator] Failed to build header image:', e);
                        }
                    }

                    // APA 7 §2.8: professional papers include running head (ALL CAPS, flush left)
                    if (runningHead) {
                        if (leftChildren.length > 0) {
                            leftChildren.push(new TextRun({ text: ' ', font: 'Times New Roman', size: 24 }));
                        }
                        leftChildren.push(new TextRun({ text: runningHead, font: 'Times New Roman', size: 24 }));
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
                                                        font: 'Times New Roman',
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
            properties: {
                titlePage: headerImageBlock?.metadata?.excludeFirstPage === true,
                page: {
                    margin: {
                        top: '1in',
                        right: '1in',
                        bottom: '1in',
                        left: '1in',
                    },
                },
            },
            children: documentBlocks.flatMap((block: any, index: number) => {
                const isPipeTableParagraph = block.type === 'Paragraph'
                    && typeof block.text === 'string'
                    && block.text.includes('|')
                    && block.text.includes('---');

                const effectiveBlock = isPipeTableParagraph
                    ? { ...block, type: 'Table' }
                    : block;

                // --- Special Handling for Title Page ---
                if (effectiveBlock.type === 'TitlePage') {
                    const m = effectiveBlock.metadata || {};
                    if (isIeee) {
                        return [
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.title) || 'Untitled', { bold: true, size: 24, spacing: bodySpacing }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.author ?? m.authors) || 'Unknown Author', { size: bodyRunSize, spacing: bodySpacing }),
                            ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || '', { size: bodyRunSize, spacing: bodySpacing }),
                            new Paragraph({ children: [], spacing: bodySpacing }),
                        ];
                    }
                    return [
                        // APA 7 says Title should be 3-4 lines down from the top.
                        // Each empty paragraph is 1 line.
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),

                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.title) || "Sin Título", { bold: true }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }), // extra blank line under title

                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.author ?? m.authors) || "Autor Desconocido"),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.course ?? m.subject ?? m.class) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.instructor ?? m.teacher ?? m.professor ?? m.tutor) || ""),
                        ...buildCenteredTitlePageParagraphs(renderTitlePageValue(m.date ?? m.fecha) || "", { pageBreakAfterLast: true })
                    ];
                }

                if (effectiveBlock.type === 'Table') {
                    tableCount++;
                    return buildTableBlock(effectiveBlock, tableCount, tagMap, docLang, citationStyle);
                }

                if (effectiveBlock.type === 'Figure') {
                    figureCount++;
                    return resolvedFigureBlocks.get(index) ?? [];
                }

                if (effectiveBlock.type === 'TableOfFigures') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        new Paragraph({
                            children: [new TextRun({ text: TOF_PLACEHOLDER, font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                if (effectiveBlock.type === 'TableOfTables') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        new Paragraph({
                            children: [new TextRun({ text: TOT_PLACEHOLDER, font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                if (effectiveBlock.type === 'TableOfContents') {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreakBefore = previousBlock && previousBlock.type !== 'TitlePage' && !['TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);
                    return [
                        // APA 7: la tabla de contenido ocupa su propia página
                        ...(needsPageBreakBefore ? [new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } })] : []),
                        // Placeholder: será reemplazado por el w:sdt completo (título + campo TOC) vía JSZip.
                        // El título va DENTRO del SDT para que Word lo detecte como parte del control.
                        new Paragraph({
                            children: [new TextRun({ text: TOC_PLACEHOLDER, font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 },
                        }),
                        // Salto de página al final para que el contenido del cuerpo empiece en página nueva
                        new Paragraph({ children: [new PageBreak()], spacing: { line: 480, lineRule: 'auto', before: 0, after: 0 } }),
                    ];
                }

                const referenceMeta: ReferenceMetadata | null = effectiveBlock.type === 'Reference'
                    ? effectiveBlock.metadata
                    : null;
                const rawText = effectiveBlock.type === 'Reference' && referenceMeta
                    ? (citationStyle === 'ieee'
                        ? formatIeeeReferenceText(effectiveBlock, getIeeeReferenceNumberForExport(effectiveBlock))
                        : buildReferencePlainText(referenceMeta, docLang))
                    : effectiveBlock.text || '';

                // Para referencias: insertar zero-width spaces en URLs largas para que
                // Word pueda hacer line-break y no se salgan del margen de la página.
                // Para headings: limpiar marcadores markdown redundantes (**) que pueden
                // quedar al importar desde Word cuando el texto tenía formato bold explícito.
                const HEADING_TYPES_SET = new Set(['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5']);
                const text = effectiveBlock.type === 'Reference'
                    ? rawText.replace(/(https?:\/\/[^\s]+)/g, (url: string) =>
                        url.replace(/([/\-_?&=#.])/g, '\u200B$1'))
                    : HEADING_TYPES_SET.has(effectiveBlock.type)
                        ? rawText.replace(/\*\*/g, '').replace(/(?<!\*)\*(?!\*)/g, '').trim()
                        : rawText;

                // Base text format
                const isBold = ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(effectiveBlock.type);
                const isItalic = !isIeee && ['Heading3', 'Heading5'].includes(effectiveBlock.type);
                const baseRunProps = { font: 'Times New Roman' as const, size: bodyRunSize, bold: isBold, italics: isItalic, color: '000000' };

                // Para tipos con citas en el cuerpo, usar parseCitationRuns para detectar (Autor, Año).
                // Usamos lista negra en lugar de lista blanca para cubrir tipos semánticos custom
                // (Introduction, Methodology, Conclusion, etc.) generados por el LLM.
                const NO_CITATIONS_TYPES = new Set(['Reference', 'TitlePage', 'Title', 'Heading1', 'Heading2', 'Heading3', 'Figure', 'Table', 'Equation']);
                const hasCitations = citationStyle === 'apa7' && !NO_CITATIONS_TYPES.has(effectiveBlock.type);
                const textRun = new TextRun({ text, ...baseRunProps });

                const paragraphOptions: any = {
                    children: effectiveBlock.type === 'Reference' && referenceMeta && citationStyle === 'apa7'
                        ? buildReferenceRuns(referenceMeta, docLang)
                        : hasCitations
                            ? parseMarkdownAndCitationRuns(text, tagMap, baseRunProps)
                            : [textRun],
                    spacing: bodySpacing,
                };

                // Alignment and Indent properties based on block type
                switch (effectiveBlock.type) {
                    case 'Title':
                    case 'Heading1':
                        paragraphOptions.alignment = isIeee ? AlignmentType.LEFT : AlignmentType.CENTER;
                        paragraphOptions.heading = HeadingLevel.HEADING_1;
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading2':
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.heading = HeadingLevel.HEADING_2;
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading3':
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.heading = HeadingLevel.HEADING_3;
                        paragraphOptions.keepNext = true;
                        // No indent
                        break;
                    case 'Heading4':
                    case 'Heading5': {
                        paragraphOptions.heading = block.type === 'Heading4' ? HeadingLevel.HEADING_4 : HeadingLevel.HEADING_5;
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.indent = isIeee ? {} : { firstLine: 720 }; // APA 7: H4/H5 son párrafos con sangría de primera línea (igual que Paragraph)
                        // APA 7: inline — la parte del título va bold (+ italic en H5), el resto normal
                        const dotIdx = text.indexOf('. ');
                        if (dotIdx > -1) {
                            const continuationText = text.slice(dotIdx + 2);
                            paragraphOptions.children = [
                                new TextRun({
                                    text: text.slice(0, dotIdx + 1),
                                    font: 'Times New Roman',
                                    size: bodyRunSize,
                                    bold: true,
                                    italics: !isIeee && block.type === 'Heading5',
                                    color: '000000'
                                }),
                                new TextRun({
                                    text: ' ',
                                    font: 'Times New Roman',
                                    size: bodyRunSize,
                                    color: '000000'
                                }),
                                ...parseMarkdownAndCitationRuns(continuationText, tagMap, { font: 'Times New Roman', size: bodyRunSize, color: '000000' }),
                            ];
                        } else {
                            // APA 7 §2.27: heading must end with period even when there is no inline paragraph
                            const headingText = text.endsWith('.') ? text : text + '.';
                            paragraphOptions.children = [
                                new TextRun({
                                    text: headingText,
                                    font: 'Times New Roman',
                                    size: bodyRunSize,
                                    bold: true,
                                    italics: !isIeee && block.type === 'Heading5',
                                    color: '000000'
                                }),
                            ];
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
                        if (isIeee) {
                            const abstractLabel = effectiveBlock.metadata?.label || 'Abstract';
                            const paragraphs = [
                                new Paragraph({
                                    children: [
                                        new TextRun({ text: `${abstractLabel}-`, font: 'Times New Roman', size: bodyRunSize, bold: true, color: '000000' }),
                                        new TextRun({ text: ` ${text}`, font: 'Times New Roman', size: bodyRunSize, color: '000000' }),
                                    ],
                                    alignment: AlignmentType.JUSTIFIED,
                                    spacing: bodySpacing,
                                }),
                            ];
                            if (kwStr) {
                                paragraphs.push(new Paragraph({
                                    children: [
                                        new TextRun({ text: 'Index Terms-', font: 'Times New Roman', size: bodyRunSize, bold: true, color: '000000' }),
                                        new TextRun({ text: ` ${kwStr}`, font: 'Times New Roman', size: bodyRunSize, color: '000000' }),
                                    ],
                                    alignment: AlignmentType.JUSTIFIED,
                                    spacing: bodySpacing,
                                }));
                            }
                            return paragraphs;
                        }
                        const keywordsParagraph = kwStr ? new Paragraph({
                            children: [
                                new TextRun({ text: effectiveBlock.metadata?.keywordsLabel || (docLang === 'en' ? 'Keywords:' : 'Palabras clave:'), font: 'Times New Roman', size: bodyRunSize, italics: true, color: '000000' }),
                                new TextRun({ text: ' ' + kwStr, font: 'Times New Roman', size: bodyRunSize, color: '000000' }),
                            ],
                            spacing: bodySpacing,
                            indent: { firstLine: 720 },
                        }) : null;
                        return [
                            new Paragraph({
                                children: [new TextRun({ text: effectiveBlock.metadata?.label || (docLang === 'en' ? 'Abstract' : 'Resumen'), font: 'Times New Roman', size: bodyRunSize, bold: true, color: '000000' })],
                                alignment: AlignmentType.CENTER,
                                spacing: bodySpacing,
                            }),
                            new Paragraph(paragraphOptions),
                            ...(keywordsParagraph ? [keywordsParagraph] : []),
                        ];
                    }
                    case 'Reference':
                        // El estilo "Bibliography" ya define la sangría francesa (0.5in).
                        // Word necesita este styleId para detectar la lista con "Actualizar bibliografía".
                        if (citationStyle === 'apa7') {
                            paragraphOptions.style = 'Bibliography';
                        }
                        // Sangría explícita en el párrafo (además del estilo) para garantizar
                        // que aparezca en document.xml y sea reconocida por Word independientemente.
                        paragraphOptions.indent = { left: 720, hanging: 720 };
                        break;
                    case 'ListItem':
                        paragraphOptions.indent = { left: 720, hanging: 720 }; // APA: bullet at margin, text at 0.5"
                        paragraphOptions.tabStops = [{ type: TabStopType.LEFT, position: 720 }];
                        paragraphOptions.keepLines = true; // Keep each list item together (multi-line)
                        // Prepend bullet character
                        paragraphOptions.children = [
                            new TextRun({ text: '\u2022\t', font: 'Times New Roman', size: bodyRunSize, color: '000000' }),
                            ...parseMarkdownAndCitationRuns(text, tagMap, baseRunProps)
                        ];
                        break;
                    case 'Equation': {
                        // Collect equation data for OMML post-processing; emit a placeholder paragraph
                        const eqIdx = equationBlocks.length;
                        equationBlocks.push({
                            index: eqIdx,
                            latex: text,
                            number: effectiveBlock.metadata?.number ?? null,
                        });
                        paragraphOptions.alignment = AlignmentType.CENTER;
                        paragraphOptions.children = [new TextRun({ text: eqPlaceholderText(eqIdx), font: 'Times New Roman', size: bodyRunSize })];
                        break;
                    }
                    case 'Paragraph':
                    default:
                        paragraphOptions.indent = isIeee ? {} : { firstLine: 720 };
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
                        wrapped.push(new TextRun({ children: [new CommentReference(cNum)], font: 'Times New Roman', size: 24 }));
                    }
                    paragraphOptions.children = wrapped;
                }

                if (block.__generatedReferenceHeading) {
                    const previousBlock = index > 0 ? documentBlocks[index - 1] : null;
                    const needsPageBreak = previousBlock && previousBlock.type !== 'TitlePage' && !['TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(previousBlock.type);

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
    const hasTables = blocks.some((b: any) => b.type === 'Table' || (b.type === 'Paragraph' && typeof b.text === 'string' && b.text.includes('|') && b.text.includes('---')));
    const hasFigures = blocks.some((b: any) => b.type === 'Figure');
    if (citationStyle === 'ieee') {
        const zip = await JSZip.loadAsync(rawBuffer);
        const docXmlFile = zip.file('word/document.xml');
        if (docXmlFile) {
            zip.file('word/document.xml', injectIeeeTwoColumnSections(await docXmlFile.async('string')));
        }
        return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    }
    if ((citationStyle !== 'apa7' || !references || references.length === 0) && !hasToc && !hasTof && !hasTot && !hasEquations && !hasTables && !hasFigures) {
        return rawBuffer;
    }

    // Inject Bibliography XML and/or TOC field using JSZip
    const zip = await JSZip.loadAsync(rawBuffer);

    // 1. Build b:Sources XML (bibliography)
    const root = create({ version: '1.0', encoding: 'UTF-8', standalone: true })
        .ele('b:Sources', {
            'xmlns:b': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'xmlns': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'SelectedStyle': '\\APASeventhEdition.xsl',
            'StyleName': 'APA',
            'Version': '7',
        });

    references.forEach((ref, index) => {
        const tag = `Ref${index + 1}`;
        const sourceType = normalizeSourceType(ref);
        const source = root.ele('b:Source');
        source.ele('b:Tag').txt(tag).up()
            .ele('b:SourceType').txt(sourceType).up()
            .ele('b:LCID').txt(WORD_CITATION_LCID).up()
            .ele('b:RefOrder').txt(String(index + 1)).up();

        if (ref.author) {
            const authorRoleByType: Record<string, string> = {
                Art: 'Artist',
                Interview: 'Interviewee',
            };
            const authorRole = ref.authorRole?.trim() || authorRoleByType[sourceType] || 'Author';
            const authorNode = source.ele('b:Author').ele(`b:${authorRole}`);
            const authors = resolveAuthors(ref);
            if (authors.some(author => author.corporate)) {
                authorNode.ele('b:Corporate').txt(authors[0].corporate ?? '').up();
            } else {
                const nameList = authorNode.ele('b:NameList');
                authors.forEach(author => {
                    const person = nameList.ele('b:Person');
                    if (author.last) person.ele('b:Last').txt(author.last).up();
                    if (author.first) person.ele('b:First').txt(author.first).up();
                    person.up();
                });
                nameList.up();
            }
            authorNode.up().up();
        }

        if (ref.title) source.ele('b:Title').txt(String(ref.title)).up();
        if (ref.year) source.ele('b:Year').txt(String(ref.year)).up();
        
        // APA 7: Publisher and SiteName mapping logic.
        const pub = ref.publisher?.trim() || '';
        const site = ref.siteName?.trim() || '';
        
        if (sourceType === 'InternetSite' || sourceType === 'DocumentFromInternetSite') {
            // For web sources, Word's APA 7 XSL uses InternetSiteTitle for the "Website Name".
            // If b:Publisher is also provided, Word often prepends it to the URL with a colon (Publisher: URL).
            // To avoid duplication, we exclusively use InternetSiteTitle for these types.
            if (site) {
                source.ele('b:InternetSiteTitle').txt(site).up();
            } else if (pub) {
                source.ele('b:InternetSiteTitle').txt(pub).up();
            }
        } else {
            // For Books, Reports, etc., b:Publisher is the expected authoritative field.
            if (pub) {
                source.ele('b:Publisher').txt(pub).up();
            } else if (site) {
                source.ele('b:Publisher').txt(site).up();
            }
        }
        
        // CRITICAL: Omit b:City for APA 7 to avoid "City: Publisher" regression
        // if (ref.city) source.ele('b:City').txt(String(ref.city)).up();

        if (ref.edition) {
            // Some Word versions are picky about non-numeric edition strings in b:Edition.
            // We strip the trailing "ed." or "ª" if present for the XML field ONLY (Word adds its own formatting).
            const cleanEd = String(ref.edition).replace(/\.*[ªºª]?\s*(?:ed|edicion|edición|edn)\.?$/i, '').trim();
            source.ele('b:Edition').txt(cleanEd).up();
        }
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
    await attachEmbeddedEditorState(zip, { blocks, comments: docComments || [] });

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

        // Match the "Referencias" heading paragraph that immediately precedes the bibliography block.
        // We need to include it inside the outer docPartGallery SDT (as Word does).
        // All [\s\S]*? segments use (?:(?!<\/w:p>)[\s\S])*? to prevent crossing paragraph boundaries
        const HEADING_RE = /(<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Heading1"\s*\/>(?:(?!<\/w:p>)[\s\S])*?<w:t[^>]*>Referencias<\/w:t>(?:(?!<\/w:p>)[\s\S])*?<\/w:p>\s*)((?:<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Bibliography"\s*\/>[\s\S]*?<\/w:p>\s*)+)/g;

        let replaced = false;
        docXml = docXml.replace(HEADING_RE, (_, headingPara, biblioParas) => {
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

        // Fallback: if heading not found (e.g. document has no "Referencias" heading), wrap only the bib block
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
            const tocXml = buildTocFieldXml(docLang);
            docXml = replacePlaceholderParagraph(docXml, TOC_PLACEHOLDER, tocXml);
        }

        // 8b. Replace TOF placeholder with Word Table of Figures field
        if (hasTof) {
            const tofXml = buildTofFieldXml(docLang);
            docXml = replacePlaceholderParagraph(docXml, TOF_PLACEHOLDER, tofXml);
        }

        // 8c. Replace table-list placeholder with Word caption TOC for tables/cuadros
        if (hasTot) {
            const totXml = buildTotFieldXml(docLang);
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
                const ommlXml = buildEquationXml(eq.latex, eq.number);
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

