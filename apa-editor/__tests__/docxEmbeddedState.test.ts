import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
    attachEmbeddedEditorState,
    hasEmbeddedEditorState,
    parseEmbeddedEditorStateXml,
    readEmbeddedEditorState,
    serializeEmbeddedEditorState,
} from '../src/lib/docxEmbeddedState';

describe('docxEmbeddedState', () => {
    it('serializes and parses blocks and comments without losing nested metadata', () => {
        const state = {
            blocks: [
                {
                    type: 'Reference',
                    text: 'Smith, J. (2024). Testing APA output.',
                    metadata: {
                        type: 'JournalArticle',
                        authors: [{ last: 'Smith', first: 'J.' }],
                        doi: '10.1234/example',
                    },
                },
                {
                    type: 'Table',
                    text: '| A | B |\n| --- | --- |\n| 1 | 2 |',
                    metadata: { title: 'Tabla 1', note: 'Nota con <xml> & signos.' },
                },
                {
                    type: 'Equation',
                    text: '\\frac{a}{b}',
                    metadata: { number: '2' },
                },
            ],
            comments: [
                {
                    text: 'Comentario completo',
                    blockIndices: [0, 1],
                    selection: 'Testing APA output',
                    author: 'Editor',
                    date: '2026-05-18T00:00:00.000Z',
                },
            ],
        };

        expect(parseEmbeddedEditorStateXml(serializeEmbeddedEditorState(state))).toEqual(state);
    });

    it('round-trips the document format of an SRS and ignores an unknown one', () => {
        const state = {
            blocks: [{ type: 'Heading1', text: 'Introducción' }],
            comments: [],
            documentFormat: 'ieee830' as const,
        };
        expect(parseEmbeddedEditorStateXml(serializeEmbeddedEditorState(state))).toEqual(state);

        const unknown = serializeEmbeddedEditorState({ ...state, documentFormat: 'mla' as any });
        expect(parseEmbeddedEditorStateXml(unknown)).toEqual({ blocks: state.blocks, comments: [] });
    });

    it('keeps files exported before the format existed readable', () => {
        const legacy = { blocks: [{ type: 'Paragraph', text: 'x' }], comments: [] };
        const parsed = parseEmbeddedEditorStateXml(serializeEmbeddedEditorState(legacy));
        expect(parsed).toEqual(legacy);
        expect(parsed).not.toHaveProperty('documentFormat');
    });

    it('attaches the editor state as a valid customXml part in a docx zip', async () => {
        const zip = new JSZip();
        zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types></Types>');
        zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships></Relationships>');

        const state = {
            blocks: [{ type: 'Figure', metadata: { src: 'data:image/png;base64,abc', title: 'Figura 1' } }],
            comments: [],
        };

        await attachEmbeddedEditorState(zip, state);

        expect(await hasEmbeddedEditorState(zip)).toBe(true);
        expect(await readEmbeddedEditorState(zip)).toEqual(state);
        expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('/customXml/itemProps2.xml');
        expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('../customXml/item2.xml');
        expect(zip.file('customXml/_rels/item2.xml.rels')).toBeTruthy();
    });

    it('returns null for malformed embedded data instead of throwing', () => {
        expect(parseEmbeddedEditorStateXml('<apa:blocks><apa:data>not-base64-json</apa:data></apa:blocks>')).toBeNull();
        expect(parseEmbeddedEditorStateXml('<apa:blocks />')).toBeNull();
    });

    it('round-trips safe model-defined types and rejects malformed metadata/comments', () => {
        const modelDefinedType = Buffer.from(JSON.stringify({
            blocks: [{ type: 'ExecutableScript', text: 'bad' }],
            comments: [],
        })).toString('base64');
        const invalidType = Buffer.from(JSON.stringify({
            blocks: [{ type: 'Unsafe\u0000Type', text: 'bad' }],
            comments: [],
        })).toString('base64');
        const invalidComment = Buffer.from(JSON.stringify({
            blocks: [{ type: 'Paragraph', text: 'ok' }],
            comments: [{ text: 'bad', selection: '', blockIndices: [99] }],
        })).toString('base64');

        expect(parseEmbeddedEditorStateXml(`<apa:blocks><apa:data>${modelDefinedType}</apa:data></apa:blocks>`)).toEqual({
            blocks: [{ type: 'ExecutableScript', text: 'bad' }],
            comments: [],
        });
        expect(parseEmbeddedEditorStateXml(`<apa:blocks><apa:data>${invalidType}</apa:data></apa:blocks>`)).toBeNull();
        expect(parseEmbeddedEditorStateXml(`<apa:blocks><apa:data>${invalidComment}</apa:data></apa:blocks>`)).toBeNull();
    });
});
