import { describe, it, expect } from 'vitest';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import JSZip from 'jszip';

describe('docxGenerator', () => {
    it('should successfully generate a docx buffer from blocks', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Introduction' },
            { type: 'Paragraph', text: 'This is a test paragraph.' }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);

        // A valid docx file starts with the local file header signature for a ZIP archive (PK\x03\x04)
        expect(buffer.toString('hex', 0, 4)).toBe('504b0304');
    });

    it('should handle completely empty blocks gracefully', async () => {
        const buffer = await generateApaDocxBuffer([]);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
    });

    it('should handle references section correctly', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                text: 'Smith, J. (2020). Book title. Publisher.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' }
            }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
    });
});
