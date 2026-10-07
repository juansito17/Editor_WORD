/**
 * Presentation is authored by the model/user in the document JSON.  Renderers
 * may interpret that data, but they must not translate labels or infer a
 * natural language from a short allow-list of locales.
 *
 * A document-wide contract can live in `metadata.documentPresentation` on any
 * block (normally the TitlePage).  Per-block overrides live in
 * `metadata.presentation`.  Both shapes intentionally stay open so a model
 * can express a language, script and APA-specific convention without the
 * runtime having to classify prose.
 */

type UnknownRecord = Record<string, unknown>;

export type PresentationContext = {
    locale: string;
    labels: Record<string, string>;
    numbering: Record<string, unknown>;
    /** Page/column geometry selected by the model or user. */
    layout: Record<string, unknown>;
    /** Font and spacing values selected by the model or user. */
    typography: Record<string, unknown>;
    /**
     * Word-specific interoperable values chosen by the model/user.  This is
     * deliberately data rather than a locale-to-LCID lookup: a locale does
     * not uniquely determine the bibliography language Word should use.
     */
    word: Record<string, unknown>;
    /**
     * Running header/footer text declared by the model (for example the IEEE 830
     * template: document title, revision/page labels and footer text). The
     * renderers print exactly these strings and never invent any.
     */
    header: Record<string, unknown>;
    footer: Record<string, unknown>;
};

export type CaptionPresentation = {
    text: string;
    label: string;
    number: string;
    title: string;
    tocEntry: string;
    position: string;
};

export type NotePresentation = {
    label: string;
    text: string;
};

/**
 * Text alternatives are presentation data too.  Keeping a structured form
 * lets Canvas use the description while DOCX exports its native accessibility
 * properties without deriving one from a caption or a language heuristic.
 */
export type ImageAlternativeText = {
    name: string;
    description: string;
    title: string;
};

/**
 * A citation is an explicit association between literal visible text and the
 * bibliography source IDs selected by the model.  It avoids making a renderer
 * recognize an author, a date marker, or a language before it can create a
 * native Word CITATION field.
 */
export type CitationPresentation = {
    text: string;
    sourceIds: string[];
    /** Optional UTF-16 offset in the block text when the literal is repeated. */
    start?: number;
};

export type CitationPresentationResolution = {
    /** True whenever the JSON intentionally provides the citations key. */
    declared: boolean;
    citations: CitationPresentation[];
};

/** A model-declared inline heading avoids treating one punctuation mark as syntax. */
export type InlineHeadingPresentation = {
    declared: boolean;
    heading: string;
    separator: string;
    text: string;
};

function asRecord(value: unknown): UnknownRecord {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as UnknownRecord
        : {};
}

function asText(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function toRoman(value: number): string {
    const numerals: Array<[number, string]> = [
        [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
        [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
    ];
    let rest = Math.trunc(value);
    let result = '';
    for (const [amount, numeral] of numerals) {
        while (rest >= amount) {
            result += numeral;
            rest -= amount;
        }
    }
    return result;
}

/**
 * Format of an automatic caption number, declared by the model (IEEE numbers
 * its tables "TABLE I"). Anything else keeps the decimal ordinal.
 */
function formatAutomaticNumber(value: number, format: unknown): string {
    if (value >= 1 && value < 4000 && format === 'upper-roman') return toRoman(value);
    if (value >= 1 && value < 4000 && format === 'lower-roman') return toRoman(value).toLowerCase();
    return String(value);
}

function asNumberText(value: unknown, automaticValue: number, format?: unknown): string {
    if (value === 'auto') return formatAutomaticNumber(automaticValue, format);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return asText(value);
}

function firstText(...values: unknown[]): string {
    for (const value of values) {
        const text = asText(value);
        if (text.trim()) return text;
    }
    return '';
}

function asNonNegativeInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}

function metadataOf(block: unknown): UnknownRecord {
    return asRecord(asRecord(block).metadata);
}

/** Returns the model-declared presentation for a single block. */
export function getBlockPresentation(block: unknown): UnknownRecord {
    return asRecord(metadataOf(block).presentation);
}

/**
 * Reads the global presentation contract without assigning a fallback locale
 * or label.  `lang` remains an alias for a BCP-47 locale only; it never causes
 * translated text to be generated.
 */
export function resolveDocumentPresentation(blocks: unknown[]): PresentationContext {
    let documentPresentation: UnknownRecord = {};
    let titlePageMetadata: UnknownRecord = {};

    for (const block of Array.isArray(blocks) ? blocks : []) {
        const record = asRecord(block);
        const metadata = metadataOf(record);
        if (Object.keys(documentPresentation).length === 0) {
            const explicit = asRecord(metadata.documentPresentation);
            const nested = asRecord(asRecord(metadata.presentation).document);
            documentPresentation = Object.keys(explicit).length > 0 ? explicit : nested;
        }
        if (record.type === 'TitlePage' && Object.keys(titlePageMetadata).length === 0) {
            titlePageMetadata = metadata;
            if (Object.keys(documentPresentation).length === 0) {
                documentPresentation = getBlockPresentation(record);
            }
        }
    }

    const labels = Object.fromEntries(
        Object.entries(asRecord(documentPresentation.labels))
            .map(([key, value]) => [key, asText(value)] as const)
            .filter(([, value]) => Boolean(value)),
    );
    const locale = firstText(
        documentPresentation.locale,
        documentPresentation.lang,
        titlePageMetadata.locale,
        titlePageMetadata.lang,
    );

    return {
        locale,
        labels,
        numbering: asRecord(documentPresentation.numbering),
        layout: asRecord(documentPresentation.layout),
        typography: asRecord(documentPresentation.typography),
        word: asRecord(documentPresentation.word),
        header: asRecord(documentPresentation.header),
        footer: asRecord(documentPresentation.footer),
    };
}

/** Returns a label exactly as declared in JSON; it never translates it. */
export function resolvePresentationLabel(
    block: unknown,
    context: PresentationContext,
    key: string,
    options: { includeMetadataLabel?: boolean } = {},
): string {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const labels = asRecord(presentation.labels);
    const directKey = `${key}Label`;
    return firstText(
        labels[key],
        presentation[directKey],
        metadata[directKey],
        options.includeMetadataLabel ? metadata.label : undefined,
        context.labels[key],
    );
}

function getCaptionRecord(block: unknown): UnknownRecord {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const presentationCaption = asRecord(presentation.caption);
    if (Object.keys(presentationCaption).length > 0) return presentationCaption;
    if (typeof metadata.caption === 'string') return { text: metadata.caption };
    return asRecord(metadata.caption);
}

/**
 * Resolves a table/figure caption from explicit JSON.  Automatic numbering is
 * only used when the model asks for it with `number: "auto"` (or in the
 * document `numbering` map); omission means no invented caption number.
 */
export function resolveCaptionPresentation(
    block: unknown,
    context: PresentationContext,
    kind: 'table' | 'figure',
    ordinal: number,
): CaptionPresentation {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const caption = getCaptionRecord(block);
    const label = firstText(caption.label, resolvePresentationLabel(block, context, kind));
    const configuredNumber = caption.number ?? presentation.number ?? metadata.captionNumber ?? context.numbering[kind];
    const numberFormat = caption.numberFormat ?? context.numbering[`${kind}Format`];
    const number = asNumberText(configuredNumber, ordinal, numberFormat);
    const text = firstText(caption.text);
    const title = firstText(caption.title, metadata.title);
    const generatedCaption = [label, number].filter(Boolean).join(' ');
    const captionText = text || generatedCaption;
    const tocEntry = firstText(
        caption.tocEntry,
        [captionText, title].filter(Boolean).join(' '),
    );
    const position = firstText(caption.position, presentation.captionPosition);

    return { text: captionText, label, number, title, tocEntry, position };
}

/** Resolves a note without stripping or adding a translated prefix. */
export function resolveNotePresentation(
    block: unknown,
    context: PresentationContext,
): NotePresentation {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const note = asRecord(presentation.note);
    return {
        label: firstText(note.label, presentation.noteLabel, metadata.noteLabel, resolvePresentationLabel(block, context, 'note')),
        text: firstText(note.text, metadata.note),
    };
}

/** Resolve literal image accessibility text from per-block JSON. */
export function resolveImageAlternativeText(block: unknown): ImageAlternativeText {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const declared = presentation.altText ?? metadata.altText;
    const altText = asRecord(declared);
    const literalDescription = typeof declared === 'string' ? declared : '';
    return {
        name: firstText(altText.name),
        description: firstText(altText.description, altText.text, literalDescription),
        title: firstText(altText.title),
    };
}

/**
 * Reads model-declared citation spans.  `metadata.presentation.citations` is
 * deliberately opt-in: declaring an empty array means that the text should
 * stay literal and no parser may guess citation syntax for that block.
 */
export function resolveCitationPresentation(block: unknown): CitationPresentationResolution {
    const presentation = getBlockPresentation(block);
    if (!Object.prototype.hasOwnProperty.call(presentation, 'citations')) {
        return { declared: false, citations: [] };
    }

    const rawCitations = presentation.citations;
    if (!Array.isArray(rawCitations)) return { declared: true, citations: [] };

    const citations = rawCitations.flatMap(item => {
        const citation = asRecord(item);
        const text = asText(citation.text);
        const sourceIds = [
            ...(Array.isArray(citation.sourceIds) ? citation.sourceIds : []),
            citation.sourceId,
        ]
            .map(value => asText(value).trim())
            .filter(Boolean);
        if (!text || sourceIds.length === 0) return [];

        const start = asNonNegativeInteger(citation.start);
        return [{
            text,
            sourceIds: Array.from(new Set(sourceIds)),
            ...(start === undefined ? {} : { start }),
        }];
    });

    return { declared: true, citations };
}

/**
 * Heading levels 4 and 5 can express their bold inline portion structurally.
 * `heading`, `separator`, and `text` are all literal; neither Canvas nor Word
 * adds a period, a space, or a translated connector.
 */
export function resolveInlineHeadingPresentation(block: unknown): InlineHeadingPresentation {
    const presentation = getBlockPresentation(block);
    const inlineHeading = asRecord(presentation.inlineHeading);
    const declared = Object.keys(inlineHeading).length > 0;
    if (!declared) return { declared: false, heading: '', separator: '', text: '' };
    return {
        declared: true,
        heading: asText(inlineHeading.heading),
        separator: asText(inlineHeading.separator),
        text: asText(inlineHeading.text),
    };
}

/** Read a model-declared title/label for navigation blocks such as TOC/TOF. */
export function resolveNavigationTitle(
    block: unknown,
    context: PresentationContext,
    key: string,
): string {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const section = asRecord(presentation[key]);
    return firstText(
        section.text,
        section.title,
        presentation[`${key}Title`],
        metadata.title,
        metadata.label,
        asRecord(block).text,
        resolvePresentationLabel(block, context, key),
    );
}

/** Read a model-declared helper text (for example a Word TOC placeholder). */
export function resolveNavigationInstruction(block: unknown, key: string): string {
    const presentation = getBlockPresentation(block);
    const section = asRecord(presentation[key]);
    return firstText(section.instruction, presentation[`${key}Instruction`]);
}

/** A single block can override the document locale with any valid BCP-47 tag. */
export function resolvePresentationLocale(block: unknown, context: PresentationContext): string {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    return firstText(presentation.locale, presentation.lang, metadata.locale, metadata.lang, context.locale);
}

/**
 * Reads Word's optional bibliography LCID exactly as declared in JSON.  When
 * omitted, the exporter omits the LCID switch/element instead of silently
 * assigning English (1033) to every document.
 */
export function resolveWordCitationLcid(context: PresentationContext): string {
    const value = context.word.citationLcid ?? context.word.lcid;
    const candidate = typeof value === 'number' && Number.isFinite(value)
        ? String(Math.trunc(value))
        : asText(value).trim();
    return /^\d+$/.test(candidate) ? candidate : '';
}

/**
 * Word's proofing/document language is also model data. `locale` is the
 * normal document-level declaration; `word.documentLocale` and its aliases
 * allow a model to distinguish it from a bibliography LCID when needed.
 */
export function resolveWordDocumentLocale(context: PresentationContext): string {
    return firstText(
        context.word.documentLocale,
        context.word.locale,
        context.word.lang,
        context.locale,
    );
}

/**
 * A reference can be authored as literal text in metadata while retaining
 * structured fields for Word interoperability.  Canvas and DOCX use the same
 * precedence so neither surface reconstructs or localizes the reference.
 */
export function resolveReferencePresentationText(block: unknown): string {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const reference = asRecord(presentation.reference);
    return firstText(metadata.formattedText, reference.text, asRecord(block).text);
}

/**
 * Appendices use the same explicit-caption contract.  The model can put a
 * literal `text` in `presentation.appendix`, or provide label/number/title.
 */
export function resolveAppendixPresentation(
    block: unknown,
    context: PresentationContext,
    ordinal: number,
): CaptionPresentation {
    const metadata = metadataOf(block);
    const presentation = getBlockPresentation(block);
    const appendix = asRecord(presentation.appendix);
    const label = firstText(appendix.label, presentation.appendixLabel, metadata.appendixLabel, metadata.label, context.labels.appendix);
    const configuredNumber = appendix.number ?? presentation.appendixNumber ?? context.numbering.appendix;
    const number = asNumberText(configuredNumber, ordinal);
    const text = firstText(appendix.text);
    const title = firstText(appendix.title, metadata.title);
    const heading = text || [label, number].filter(Boolean).join(' ');
    return {
        text: heading,
        label,
        number,
        title,
        tocEntry: firstText(appendix.tocEntry, [heading, title].filter(Boolean).join(' ')),
        position: firstText(appendix.position, presentation.appendixPosition),
    };
}
