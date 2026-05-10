import { describe, expect, it } from 'vitest';
import { classifyTaskTypeLLM } from '@/app/api/chat-edit/route';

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

    it('falls back to the existing non-document behavior when there is no loaded document', async () => {
        const taskType = await classifyTaskTypeLLM(
            'Lee todo el documento',
            false,
            async () => 'document_review',
        );

        expect(taskType).toBe('general_query');
    });
});
