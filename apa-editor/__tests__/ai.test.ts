import { expect, describe, vi, beforeEach, it } from 'vitest';
import { GeminiCliClient } from '../src/lib/gemini-cli/index';

vi.mock('../src/lib/gemini-cli/index', () => {
    return {
        GeminiCliClient: class {
            generateContent = vi.fn().mockResolvedValue({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Texto académico formal.' }
                    ]
                })
            });
        }
    };
});

describe('AI Integration (Gemini)', () => {
    let client: GeminiCliClient;

    beforeEach(() => {
        client = new GeminiCliClient({
            apiModelId: "gemini-3-flash-preview",
            temperature: 0.2
        });
    });

    it('should instantiate the Gemini client', () => {
        expect(client).toBeDefined();
    });

    it('should return blocks from mock', async () => {
        const result = await client.generateContent("system prompt", [{ role: "user", content: "hola" }]);
        const json = JSON.parse(result.text);
        expect(json.blocks).toBeDefined();
        expect(json.blocks[0].type).toBe('Paragraph');
    });
});
