import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/documentVersionStore', () => ({ snapshotVersion: vi.fn() }));

import { parseLegacyAnswer, sendAgentFinalResponse } from '../src/lib/chat-edit/agentResponse';
import { createAgentSessionOutputs, runAgentSessionTool } from '../src/lib/chat-edit/agentSessionTools';
import type { AgentLoopResult } from '../src/lib/chat-edit/agentLoop';

const result = (overrides: Partial<AgentLoopResult> = {}): AgentLoopResult => ({
    text: '',
    toolCalls: [],
    turns: 1,
    exitReason: 'completed',
    unresolvedEditWarnings: [],
    nativeWebSearchCitations: [],
    ...overrides,
});

async function finalize(overrides: Partial<Parameters<typeof sendAgentFinalResponse>[0]> = {}) {
    const send = vi.fn();
    await sendAgentFinalResponse({
        result: result(),
        blocks: [{ type: 'Paragraph', text: 'original' }],
        blocksModified: false,
        hasDocument: true,
        readOnly: false,
        snapshotMessage: 'pedido',
        sessionOutputs: createAgentSessionOutputs(),
        send,
        ...overrides,
    });
    const payloads = send.mock.calls.map(([payload]) => payload);
    return { payloads, final: payloads.at(-1) };
}

describe('sendAgentFinalResponse', () => {
    it('delivers a conversational answer as is, without touching the document', async () => {
        const { final } = await finalize({ result: result({ text: '¡Hola! ¿En qué te ayudo?' }) });

        expect(final).toEqual({ blocks: null, explanation: '¡Hola! ¿En qué te ayudo?' });
    });

    it('returns the blocks changed by tools together with the answer', async () => {
        const edited = [{ type: 'Paragraph', text: 'corregido' }];
        const { final } = await finalize({ result: result({ text: 'Corregí el párrafo.' }), blocks: edited, blocksModified: true });

        expect(final.blocks).toEqual(edited);
        expect(final.explanation).toBe('Corregí el párrafo.');
    });

    it('says when the task stopped at the turn limit or left edits unapplied', async () => {
        const { final } = await finalize({
            result: result({ text: 'Avancé con la mitad.', exitReason: 'turn_limit', unresolvedEditWarnings: ['edit_document: Op omitida'] }),
        });

        expect(final.explanation).toContain('Avancé con la mitad.');
        expect(final.explanation).toContain('límite de pasos');
        expect(final.explanation).toContain('Op omitida');
    });

    it('applies the ops of an answer written in the legacy JSON contract', async () => {
        const { final } = await finalize({
            result: result({ text: '---JSON---\n{"ops":[{"op":"modify","index":0,"block":{"type":"Paragraph","text":"nuevo"}}]}\n---EXPLICACIÓN---\nCambié el párrafo.' }),
        });

        // The edited document is returned with stable ids, so the next request can address its blocks.
        expect(final.blocks).toEqual([{ type: 'Paragraph', text: 'nuevo', id: expect.stringMatching(/^b-/) }]);
        expect(final.explanation).toBe('Cambié el párrafo.');
    });

    it('does not apply legacy ops in Plan mode', async () => {
        const { final } = await finalize({
            readOnly: true,
            result: result({ text: '---JSON---\n{"ops":[{"op":"delete","index":0}]}\n---EXPLICACIÓN---\nPlan propuesto.' }),
        });

        expect(final.blocks).toBeNull();
        expect(final.explanation).toBe('Plan propuesto.');
    });

    it('blocks a legacy answer that would drop most of the document', async () => {
        const blocks = Array.from({ length: 10 }, (_, i) => ({ type: 'Paragraph', text: `p${i}` }));
        const { final } = await finalize({
            blocks,
            result: result({ text: '---JSON---\n{"blocks":[{"type":"Paragraph","text":"solo uno"}]}\n---EXPLICACIÓN---\nListo.' }),
        });

        expect(final.blocks).toBeNull();
        expect(final.explanation).toContain('salida parcial');
    });

    it('delivers comments and preferences recorded by the session tools', async () => {
        const outputs = createAgentSessionOutputs();
        runAgentSessionTool({ name: 'add_comments', args: { comments: [{ text: 'Falta cita', blockIndices: [0] }] } }, outputs);
        runAgentSessionTool({ name: 'mark_comments_resolved', args: { ids: ['c1'] } }, outputs);
        runAgentSessionTool({ name: 'remember_preference', args: { key: 'institución', value: 'Universidad X', category: 'project_fact' } }, outputs);

        const { payloads, final } = await finalize({ result: result({ text: 'Dejé un comentario.' }), sessionOutputs: outputs });

        expect(payloads.find(p => p.memory_set)?.memory_set).toEqual([{ key: 'institución', value: 'Universidad X', category: 'project_fact' }]);
        expect(final.newComments).toEqual([{ text: 'Falta cita', blockIndices: [0], selection: '' }]);
        expect(final.resolvedCommentIds).toEqual(['c1']);
    });

    it('keeps the edits when the provider failed before the answer', async () => {
        const edited = [{ type: 'Heading1', text: 'El ciclo del agua' }];
        const { final } = await finalize({
            result: result({ exitReason: 'interrupted', interruption: 'Rate limit exceeded' }),
            blocks: edited,
            blocksModified: true,
        });

        expect(final.blocks).toEqual(edited);
        expect(final.explanation).toContain('Rate limit exceeded');
        expect(final.explanation).toContain('Se conservaron los cambios');
    });

    it('never leaves the user without an answer', async () => {
        const { final } = await finalize({ result: result({ text: '' }), blocks: [{ type: 'Paragraph', text: 'x' }], blocksModified: true });

        expect(final.explanation).toBe('Apliqué los cambios en el documento.');
    });
});

describe('parseLegacyAnswer', () => {
    it('ignores plain Markdown answers', () => {
        expect(parseLegacyAnswer('## Resumen\n\nEl documento trata de redes.')).toBeNull();
    });

    it('recognizes a bare JSON answer with known fields', () => {
        expect(parseLegacyAnswer('{"blocks":null,"explanation":"Hola"}')?.explanation).toBe('Hola');
    });
});
