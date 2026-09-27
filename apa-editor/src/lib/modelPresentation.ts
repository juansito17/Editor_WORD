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
    /**
     * Word-specific interoperable values chosen by the model/user.  This is
     * deliberately data rather than a locale-to-LCID lookup: a locale does
     * not uniquely determine the bibliography language Word should use.
     */
    word: Record<string, unknown>;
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

function asRecord(value: unknown): UnknownRecord {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as UnknownRecord
        : {};
}

function asText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function asNumberText(value: unknown, automaticValue: number): string {
    if (value === 'auto') return String(automaticValue);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return asText(value);
}

function firstText(...values: unknown[]): string {
    for (const value of values) {
        const text = asText(value);
        if (text) return text;
    }
    return '';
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
        word: asRecord(documentPresentation.word),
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
    const number = asNumberText(configuredNumber, ordinal);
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
        : asText(value);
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
