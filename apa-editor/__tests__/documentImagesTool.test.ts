import { describe, expect, it, vi } from 'vitest';
import { documentImageIndices, runViewDocumentImagesTool, viewDocumentImagesDeclaration } from '../src/lib/chat-edit/documentImagesTool';
import { runAgentLoop } from '../src/lib/chat-edit/agentLoop';
import { buildResponsesInput } from '../src/lib/llm/responsesInput';
import type { LLMMessage } from '../src/lib/llm';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const blocks = [
    { type: 'Heading1', content: 'Resultados' },
    { type: 'Figure', id: 'fig1', metadata: { src: png, presentation: { caption: { title: 'Tasa de aprobación' } } } },
    { type: 'Figure', metadata: { src: 'data:image/svg+xml;base64,PHN2Zz4=' } },
    { type: 'HeaderImage', metadata: { src: 'https://example.com/logo.png' } },
];
const call = (indices: unknown) => ({ name: 'view_document_images', args: { indices } });

describe('view_document_images', () => {
    it('lists only embedded image blocks in its declaration', () => {
        expect(documentImageIndices(blocks)).toEqual([1, 2]);
        expect(viewDocumentImagesDeclaration(blocks).description).toContain('[1] #fig1 Figure: Tasa de aprobación');
    });

    it('collects the requested images and summarizes them', () => {
        const { result, images } = runViewDocumentImagesTool(call([1]), blocks, 1024);
        expect(images).toEqual([{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }]);
        expect(result).toMatch(/^Se adjuntan 1 imagen/);
    });

    it('skips non-image blocks, unsupported formats, external sources and oversized images', () => {
        expect(runViewDocumentImagesTool(call([0, 2, 3]), blocks, 1024)).toEqual({
            result: expect.stringMatching(/^Error: .*\[0\] no es un bloque de imagen.*svg\+xml no admitido.*\[3\] la imagen no está incrustada/),
            images: [],
        });
        expect(runViewDocumentImagesTool(call([1]), blocks, 2).result).toMatch(/demasiado grande/);
        expect(runViewDocumentImagesTool(call([]), blocks, 1024).result).toMatch(/^Error/);
    });

    it('shows the collected images to the model on its next turn', async () => {
        const pending: Array<{ data: string; mimeType: string }> = [];
        const seen: LLMMessage[][] = [];
        const turns = ['\x00TOOL_CALL\x00' + JSON.stringify({ name: 'view_document_images', args: { indices: [1] } }), 'La figura muestra barras.'];
        const provider = {
            async *stream(_system: string, messages: LLMMessage[]) { seen.push([...messages]); yield turns[seen.length - 1]; },
            complete: vi.fn(),
        };
        const result = await runAgentLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: '¿Qué muestra la figura 1?' }],
            tools: [viewDocumentImagesDeclaration(blocks)],
            llmProvider: provider as any,
            llmOptions: {},
            send: vi.fn(),
            executeTool: vi.fn(async (toolCall: any) => {
                const { result, images } = runViewDocumentImagesTool(toolCall, blocks, 1024);
                pending.push(...images);
                return result;
            }),
            takeToolImages: () => pending.splice(0),
        });

        expect(result.text).toBe('La figura muestra barras.');
        const last = seen[1][seen[1].length - 1];
        expect(last.attachments).toEqual([expect.objectContaining({ kind: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' })]);
        // Codex (Responses API) receives them as input_image after the function output.
        const input = buildResponsesInput('', seen[1]) as any[];
        const outputIndex = input.findIndex(item => item.type === 'function_call_output');
        expect(input[outputIndex + 1].content).toContainEqual({ type: 'input_image', image_url: png });
    });
});
