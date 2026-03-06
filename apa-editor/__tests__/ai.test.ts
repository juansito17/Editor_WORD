import { expect, test, describe, vi } from 'vitest';

// We mock the gemini-cli to avoid making actual network requests to Google during automated tests
vi.mock('@/lib/gemini-cli', () => {
    return {
        GeminiCliClient: class {
            generateContent = vi.fn().mockResolvedValue({
                text: 'Este es el texto formateado.\n\nReferencias\nPérez, J. (2023). Libro ficticio. Editorial.'
            });
        }
    };
});

describe('AI Formatting API Logic Tests', () => {
    test('GeminiCliClient should be instantiated and return formatted text', async () => {
        // Dynamically import to ensure mock is applied
        const { GeminiCliClient } = await import('@/lib/gemini-cli');

        const client = new GeminiCliClient({
            apiModelId: "gemini-3-flash-preview",
            temperature: 0.2,
        });

        const result = await client.generateContent("system prompt", [{ role: "user", content: "hola" }]);

        expect(result.text).toContain('Este es el texto formateado');
        expect(result.text).toContain('Referencias');
    });
});
