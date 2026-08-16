import { describe, expect, it } from 'vitest';
import { classifyTaskTypeLLM } from '@/app/api/chat-edit/route';
import { buildCreationFallbackBlocks } from '@/lib/chat-edit/singleLoopFinalResponse';

describe('classifyTaskTypeLLM', () => {
    it('uses the model decision to route document analysis as review-only', async () => {
        const calls: Array<{ systemPrompt: string; prompt: string }> = [];
        const callModel = async (systemPrompt: string, prompt: string) => {
            calls.push({ systemPrompt, prompt });
            return 'document_review';
        };

        const taskType = await classifyTaskTypeLLM(
            'Lee todo el documento, mira si todo lo que se dice tiene coherencia y esta conectado con la idea del proyecto. Hazme un analisis general.',
            true,
            callModel,
        );

        expect(taskType).toBe('document_review');
        expect(calls).toHaveLength(1);
        expect(calls[0].prompt).toContain('Lee todo el documento');
    });

    it('routes a creation request on a blank canvas to document editing', async () => {
        const taskType = await classifyTaskTypeLLM(
            'Informe sobre el nuevo presidente de Colombia. Averigua sus datos.',
            false,
            async () => 'simple_edit',
        );

        expect(taskType).toBe('simple_edit');
    });

    it('respects the model decision on a blank canvas without local keyword overrides', async () => {
        const taskType = await classifyTaskTypeLLM(
            '¿Quién es el nuevo presidente de Colombia?',
            false,
            async () => 'document_review',
        );

        expect(taskType).toBe('document_review');
    });

    it('uses a conservative chat fallback only when the classifier does not answer', async () => {
        const taskType = await classifyTaskTypeLLM(
            'Redacta algo sobre este tema',
            false,
            async () => 'respuesta no válida',
        );

        expect(taskType).toBe('general_query');
    });

    it('converts a plain report response into APA document blocks when structured blocks are missing', () => {
        const blocks = buildCreationFallbackBlocks({
            request: 'Informe sobre el nuevo presidente de Colombia. Averigua sus datos.',
            text: '# Informe sobre el nuevo presidente de Colombia\n\n## Introducción\n\nEste informe presenta los datos disponibles y los conserva para revisión.',
            citations: [{
                url: 'https://example.com/presidencia',
                title: 'Perfil institucional',
            }],
        });

        expect(blocks[0]).toMatchObject({ type: 'TitlePage', metadata: { title: expect.stringContaining('Informe') } });
        expect(blocks).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'Heading2', text: 'Introducción' }),
            expect.objectContaining({ type: 'Paragraph', text: expect.stringContaining('datos disponibles') }),
            expect.objectContaining({
                type: 'BibliographicSource',
                text: expect.stringContaining('https://example.com/presidencia'),
                metadata: expect.objectContaining({ semanticRole: 'reference' }),
            }),
        ]));
    });
});
