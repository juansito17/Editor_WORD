import { describe, expect, it, vi } from 'vitest';

const { createProviderMock } = vi.hoisted(() => ({
    createProviderMock: vi.fn(),
}));

vi.mock('@/lib/llm/factory', () => ({
    createProvider: createProviderMock,
}));

describe('mergedWordsFixer', () => {
    it('usa OpenAI Codex como motor interno', async () => {
        const complete = vi.fn().mockResolvedValue(JSON.stringify({
            blocks: [{
                blockIndex: 3,
                originalText: 'enel estudio',
                correctedText: 'en el estudio',
                changes: [{ before: 'enel', after: 'en el' }],
            }],
        }));
        createProviderMock.mockReturnValue({ complete });

        const { fixMergedWordsWithCodex } = await import('../src/lib/mergedWordsFixer');
        const result = await fixMergedWordsWithCodex({
            blocks: [{ index: 3, type: 'Paragraph', text: 'enel estudio' }],
            providerConfig: {
                type: 'github-copilot',
                codexToken: 'codex-token',
                codexModel: 'gpt-5.5',
            } as any,
        });

        expect(createProviderMock).toHaveBeenCalledWith(expect.objectContaining({
            type: 'openai-codex',
            codexToken: 'codex-token',
            codexModel: 'gpt-5.5',
            codexNativeWebSearchEnabled: false,
        }));
        expect(createProviderMock).not.toHaveBeenCalledWith(expect.objectContaining({
            type: 'github-copilot',
        }));
        expect(result.blocks[0].correctedText).toBe('en el estudio');
    });
});
