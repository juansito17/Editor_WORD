import crypto from 'crypto';
import type JSZip from 'jszip';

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
};

export const EDITOR_STATE_SCHEMA_URI = 'urn:apa-editor:blocks';
export const EDITOR_STATE_PART = 'customXml/item2.xml';
export const EDITOR_STATE_PROPS_PART = 'customXml/itemProps2.xml';
export const EDITOR_STATE_RELS_PART = 'customXml/_rels/item2.xml.rels';

const CUSTOM_XML_PROPS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';
const CUSTOM_XML_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml';
const CUSTOM_XML_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps';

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
    if (Array.isArray(value)) {
        return { blocks: value, comments: [] };
    }

    if (!value || typeof value !== 'object') return null;

    const candidate = value as { blocks?: unknown; comments?: unknown };
    if (!Array.isArray(candidate.blocks)) return null;

    return {
        blocks: candidate.blocks,
        comments: Array.isArray(candidate.comments) ? candidate.comments as EmbeddedEditorComment[] : [],
    };
}

export function serializeEmbeddedEditorState(state: EmbeddedEditorState): string {
    const payload = Buffer.from(JSON.stringify({
        blocks: state.blocks,
        comments: state.comments,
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

    try {
        const json = Buffer.from(unescapeXmlText(dataMatch[1].trim()), 'base64').toString('utf-8');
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
    zip.file(EDITOR_STATE_PART, serializeEmbeddedEditorState(state));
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
