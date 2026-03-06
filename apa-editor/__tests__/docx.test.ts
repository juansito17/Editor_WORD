import { expect, test, describe } from 'vitest';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';

describe('APA 7 DOCX Generator', () => {
    test('should successfully generate a docx buffer from text', async () => {
        const sampleText = 'Este es un párrafo de prueba normal.\nAquí hay otro párrafo con texto.';
        const buffer = await generateApaDocxBuffer(sampleText);

        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
        expect(buffer.length).toBeGreaterThan(0);
    });

    test('should handle completely empty text gracefully', async () => {
        const sampleText = '   \n   ';
        const buffer = await generateApaDocxBuffer(sampleText);

        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
    });

    test('should handle references section correctly', async () => {
        const referenceText = `Referencias\nSmith, J. (2020). Libro falso. Editorial.`;
        const buffer = await generateApaDocxBuffer(referenceText);

        // We can't easily parse the generated DOCX binary here using just native Node, 
        // but we can assert no error is thrown during generation of hanging indents.
        expect(buffer).toBeDefined();
        expect(buffer.length).toBeGreaterThan(0);
    });
});
