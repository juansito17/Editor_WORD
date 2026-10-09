import crypto from 'crypto';
import type JSZip from 'jszip';
import { isDocumentFormat, type DocumentFormat } from './documentFormat';
import { isSemanticBlockType } from './semanticBlockType';

export type EmbeddedEditorComment = {
    text: string;
    blockIndices: number[];
    selection: string;
    author?: string;
    date?: string;
    status?: string;
};

export type EmbeddedEditorState = {
    blocks: unknown[];
    comments: EmbeddedEditorComment[];
    /**
     * Document format of an exported SRS, so re-importing the file restores it.
     * Absent for APA/IEEE exports, which rely on the editor's own setting.
     */
    documentFormat?: DocumentFormat;
    /**
     * Fingerprint of the visible text at export time. When the file is later edited in Word
     * the fingerprint no longer matches and the embedded blocks are known to be out of date.
     */
    textFingerprint?: string;
};

export const EDITOR_STATE_SCHEMA_URI = 'urn:apa-editor:blocks';
export const EDITOR_STATE_PART = 'customXml/item2.xml';
export const EDITOR_STATE_PROPS_PART = 'customXml/itemProps2.xml';
export const EDITOR_STATE_RELS_PART = 'customXml/_rels/item2.xml.rels';

const CUSTOM_XML_PROPS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';
const CUSTOM_XML_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml';
const CUSTOM_XML_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps';
const MAX_EMBEDDED_BLOCKS = 5_000;
const MAX_EMBEDDED_COMMENTS = 2_000;
const MAX_EMBEDDED_TEXT_CHARS = 5_000_000;
const MAX_EMBEDDED_BASE64_CHARS = 14 * 1024 * 1024;
/** Paragraph styles that Word regenerates by itself (tables of contents / figures): ignored by the fingerprint. */
const GENERATED_PARAGRAPH_STYLE = /<w:pStyle w:val="(?:TOC\d*|TDC\d*|TableofFigures|TableOfFigures|Tabladeilustraciones|Tabladeilustraciones\d*)"/i;
/**
 * Word localizes style ids (TOC1, TDC1, TM1, Verzeichnis1…) but keeps the
 * built-in style name in English in styles.xml ("toc 1", "table of figures"),
 * so the name identifies a generated style in any Word language.
 */
const GENERATED_STYLE_NAME = /^(?:toc \d+|table of figures)$/i;

async function generatedParagraphStyleIds(zip: JSZip): Promise<Set<string>> {
    const ids = new Set<string>();
    const xml = await zip.file('word/styles.xml')?.async('string');
    if (typeof xml !== 'string') return ids;
    for (const style of xml.match(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g) ?? []) {
        const id = style.match(/w:styleId="([^"]+)"/)?.[1];
        const name = style.match(/<w:name w:val="([^"]+)"/)?.[1];
        if (id && name && GENERATED_STYLE_NAME.test(name.trim())) ids.add(id);
    }
    return ids;
}

function hasGeneratedParagraphStyle(paragraph: string, generatedIds: Set<string>): boolean {
    if (GENERATED_PARAGRAPH_STYLE.test(paragraph)) return true;
    const styleId = paragraph.match(/<w:pStyle w:val="([^"]+)"/)?.[1];
    return Boolean(styleId && generatedIds.has(styleId));
}

/**
 * Hash of the body text of a .docx (paragraph text only; fields, tables of contents and zero-width
 * characters are left out so that Word refreshing them does not look like a user edit).
 */
export async function computeDocxTextFingerprint(zip: JSZip): Promise<string | undefined> {
    const file = zip.file('word/document.xml');
    if (!file) return undefined;
    const xml = await file.async('string');
    if (typeof xml !== 'string') return undefined;
    const generatedIds = await generatedParagraphStyleIds(zip);
    const text = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [])
        .filter(paragraph => !hasGeneratedParagraphStyle(paragraph, generatedIds))
        .map(paragraph => (paragraph.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? [])
            .map(run => run.replace(/<[^>]+>/g, ''))
            .join(''))
        .join('\n')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

/** True/false when the file's text still matches the export; undefined when it cannot be known. */
export async function isEmbeddedStateStale(zip: JSZip, state: EmbeddedEditorState): Promise<boolean | undefined> {
    if (!state.textFingerprint) return undefined;
    const current = await computeDocxTextFingerprint(zip);
    return current ? current !== state.textFingerprint : undefined;
}

function escapeXmlText(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function unescapeXmlText(value: string): string {
    return value
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function normalizeEmbeddedState(value: unknown): EmbeddedEditorState | null {
    const candidate = Array.isArray(value)
        ? { blocks: value, comments: [] }
        : value as { blocks?: unknown; comments?: unknown; documentFormat?: unknown };
    if (!candidate || typeof candidate !== 'object') return null;
    if (!Array.isArray(candidate.blocks)) return null;
    const blocks = candidate.blocks;
    if (blocks.length > MAX_EMBEDDED_BLOCKS) return null;

    let textChars = 0;
    for (const block of blocks) {
        if (!block || typeof block !== 'object') return null;
        const record = block as Record<string, unknown>;
        // The embedded state is the lossless transport for Canvas blocks. It
        // must accept any valid model-defined semantic label, not only the
        // renderer's current built-in vocabulary.
        if (!isSemanticBlockType(record.type)) return null;
        if (record.text !== undefined && typeof record.text !== 'string') return null;
        textChars += typeof record.text === 'string' ? record.text.length : 0;
        if (textChars > MAX_EMBEDDED_TEXT_CHARS) return null;
        if (record.metadata !== undefined && (record.metadata === null || typeof record.metadata !== 'object' || Array.isArray(record.metadata))) {
            return null;
        }
    }

    const comments = Array.isArray(candidate.comments) ? candidate.comments : [];
    if (comments.length > MAX_EMBEDDED_COMMENTS) return null;
    if (comments.some(comment => {
        if (!comment || typeof comment !== 'object') return true;
        const item = comment as Record<string, unknown>;
        return typeof item.text !== 'string'
            || typeof item.selection !== 'string'
            || !Array.isArray(item.blockIndices)
            || item.blockIndices.some(index => !Number.isInteger(index) || Number(index) < 0 || Number(index) >= blocks.length);
    })) return null;

    const documentFormat = !Array.isArray(value) && isDocumentFormat(candidate.documentFormat)
        ? candidate.documentFormat
        : undefined;
    const textFingerprint = !Array.isArray(value)
        && typeof (candidate as { textFingerprint?: unknown }).textFingerprint === 'string'
        && /^[0-9a-f]{16,64}$/.test((candidate as { textFingerprint: string }).textFingerprint)
        ? (candidate as { textFingerprint: string }).textFingerprint
        : undefined;
    return {
        blocks,
        comments: comments as EmbeddedEditorComment[],
        ...(documentFormat ? { documentFormat } : {}),
        ...(textFingerprint ? { textFingerprint } : {}),
    };
}

export function serializeEmbeddedEditorState(state: EmbeddedEditorState): string {
    const payload = Buffer.from(JSON.stringify({
        blocks: state.blocks,
        comments: state.comments,
        ...(state.documentFormat ? { documentFormat: state.documentFormat } : {}),
        ...(state.textFingerprint ? { textFingerprint: state.textFingerprint } : {}),
    }), 'utf-8').toString('base64');

    return [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        `<apa:blocks xmlns:apa="${EDITOR_STATE_SCHEMA_URI}">`,
        `<apa:data>${escapeXmlText(payload)}</apa:data>`,
        '</apa:blocks>',
    ].join('');
}

export function parseEmbeddedEditorStateXml(xml: string): EmbeddedEditorState | null {
    const dataMatch = xml.match(/<apa:data>([\s\S]*?)<\/apa:data>/);
    if (!dataMatch) return null;
    const encoded = unescapeXmlText(dataMatch[1].trim());
    if (encoded.length > MAX_EMBEDDED_BASE64_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null;

    try {
        const json = Buffer.from(encoded, 'base64').toString('utf-8');
        return normalizeEmbeddedState(JSON.parse(json));
    } catch {
        return null;
    }
}

export async function hasEmbeddedEditorState(zip: JSZip): Promise<boolean> {
    const file = zip.file(EDITOR_STATE_PART);
    if (!file) return false;
    const xml = await file.async('string');
    return parseEmbeddedEditorStateXml(xml) !== null;
}

export async function readEmbeddedEditorState(zip: JSZip): Promise<EmbeddedEditorState | null> {
    const file = zip.file(EDITOR_STATE_PART);
    if (!file) return null;
    return parseEmbeddedEditorStateXml(await file.async('string'));
}

export async function attachEmbeddedEditorState(zip: JSZip, state: EmbeddedEditorState): Promise<void> {
    const textFingerprint = state.textFingerprint ?? await computeDocxTextFingerprint(zip);
    zip.file(EDITOR_STATE_PART, serializeEmbeddedEditorState({ ...state, ...(textFingerprint ? { textFingerprint } : {}) }));
    zip.file(
        EDITOR_STATE_PROPS_PART,
        `<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{${crypto.randomUUID().toUpperCase()}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${EDITOR_STATE_SCHEMA_URI}"/></ds:schemaRefs></ds:datastoreItem>`
    );
    zip.file(
        EDITOR_STATE_RELS_PART,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${CUSTOM_XML_PROPS_REL_TYPE}" Target="itemProps2.xml"/></Relationships>`
    );

    const contentTypesFile = zip.file('[Content_Types].xml');
    if (contentTypesFile) {
        let contentTypesXml = await contentTypesFile.async('string');
        if (!contentTypesXml.includes(EDITOR_STATE_PROPS_PART)) {
            contentTypesXml = contentTypesXml.replace(
                '</Types>',
                `<Override PartName="/${EDITOR_STATE_PROPS_PART}" ContentType="${CUSTOM_XML_PROPS_CONTENT_TYPE}"/></Types>`
            );
        }
        zip.file('[Content_Types].xml', contentTypesXml);
    }

    const docRelsFile = zip.file('word/_rels/document.xml.rels');
    if (docRelsFile) {
        let relsXml = await docRelsFile.async('string');
        if (!relsXml.includes(EDITOR_STATE_PART)) {
            relsXml = relsXml.replace(
                '</Relationships>',
                `<Relationship Id="rIdBlocks1" Type="${CUSTOM_XML_REL_TYPE}" Target="../${EDITOR_STATE_PART}"/></Relationships>`
            );
        }
        zip.file('word/_rels/document.xml.rels', relsXml);
    }
}
