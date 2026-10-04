import { describe, expect, it, vi } from 'vitest';
import { handleLegacyFinalBlocks } from '@/lib/chat-edit/legacyFinalBlocksHandling';
import { addStep, createThinkingChain } from '@/lib/thinkingChain';

const invented = [{ literal: '(Anthropic, 2025)', sourceId: 'a' }];
const valid = [{ text: '(Anthropic, 2025)', sourceIds: ['a'] }];

const paragraph = (id: string, text: string, citations?: unknown) => ({
    id,
    type: 'Paragraph',
    text,
    metadata: citations === undefined ? {} : { presentation: { citations } },
});

function run(overrides: {
    blocks: any[];
    candidate: any[];
    generationAttempt?: number;
    sectionInfo?: { start: number; end: number } | null;
}) {
    const chain = createThinkingChain();
    const generationStep = addStep(chain, { phase: 'execute', label: 'Generación', status: 'running' } as any);
    return handleLegacyFinalBlocks({
        parsed: { blocks: overrides.candidate, replace_document: true },
        explanation: '',
        blocks: overrides.blocks,
        sectionInfo: overrides.sectionInfo ?? null,
        generationAttempt: overrides.generationAttempt ?? 0,
        generationStep,
        chain,
        hasDocument: true,
        taskType: 'edit',
        snapshotMessage: 'test',
        chatImages: [],
        send: vi.fn(async () => undefined),
    });
}

describe('handleLegacyFinalBlocks citation contract', () => {
    const original = [paragraph('p1', 'Primero (Anthropic, 2025).'), paragraph('p2', 'Segundo.')];

    it('asks the model to retry when returned blocks declare malformed citations', async () => {
        const result = await run({
            blocks: original,
            candidate: [paragraph('p1', 'Primero (Anthropic, 2025).', invented), original[1]],
        });

        expect(result.action).toBe('retry');
        if (result.action === 'retry') {
            expect(result.retryGenContext).toContain('Claves no reconocidas: literal');
            expect(result.retryGenContext).toContain('"sourceIds":["id-de-la-referencia"]');
        }
    });

    it('keeps the document unchanged on the last attempt instead of accepting the blocks', async () => {
        const result = await run({
            blocks: original,
            candidate: [paragraph('p1', 'Primero (Anthropic, 2025).', invented), original[1]],
            generationAttempt: 2,
        });

        expect(result.action).toBe('ok');
        if (result.action === 'ok') {
            expect(result.finalBlocks).toBe(original);
            expect(result.opsWarnings.join('\n')).toContain('documento conservado');
        }
    });

    it('accepts well-formed citations', async () => {
        const candidate = [paragraph('p1', 'Primero (Anthropic, 2025).', valid), original[1]];
        const result = await run({ blocks: original, candidate });

        expect(result.action).toBe('ok');
        if (result.action === 'ok') expect(result.finalBlocks).toEqual(candidate);
    });

    it('does not reject a declaration the document already had', async () => {
        const legacy = [paragraph('p1', 'Primero (Anthropic, 2025).', invented), original[1]];
        const candidate = [legacy[0], paragraph('p2', 'Segundo, ampliado.')];
        const result = await run({ blocks: legacy, candidate });

        expect(result.action).toBe('ok');
        if (result.action === 'ok') expect(result.finalBlocks).toEqual(candidate);
    });

    it('returns no change, not the whole document, when a rejected section result is the last attempt', async () => {
        const result = await run({
            blocks: original,
            candidate: [paragraph('p1', 'Primero (Anthropic, 2025).', invented)],
            sectionInfo: { start: 0, end: 0 },
            generationAttempt: 2,
        });

        expect(result.action).toBe('ok');
        if (result.action === 'ok') expect(result.finalBlocks).toBeNull();
    });
});
