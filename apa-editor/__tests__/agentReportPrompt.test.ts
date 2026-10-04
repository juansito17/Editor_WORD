import { describe, expect, it } from 'vitest';
import { buildSingleLoopInitialPrompt } from '../src/lib/chat-edit/singleLoopRuntime';

function agentPrompt(overrides: Partial<Parameters<typeof buildSingleLoopInitialPrompt>[0]> = {}) {
    return buildSingleLoopInitialPrompt({
        provider: 'gemini-api',
        intentMessage: 'Informe sobre el nuevo presidente de Colombia. Averigua sus datos',
        hasDocument: true,
        documentCreationRequested: false,
        sectionInfo: null,
        editScope: 'full',
        blocks: [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Texto del documento.' },
        ],
        focalIndices: new Set(),
        reviewOnly: false,
        planOnly: false,
        citationStyle: 'apa7',
        ...overrides,
    });
}

describe('agent prompt: report requests', () => {
    it('delivers a report about a topic in the document, not in the chat', () => {
        const prompt = agentPrompt();

        expect(prompt).toContain('## Informes: documento o chat');
        expect(prompt).toContain('SOBRE UN TEMA');
        expect(prompt).toContain('escríbelo con edit_document; no lo entregues como respuesta de chat');
        expect(prompt).toContain('describen cómo reunir los datos, no dónde entregarlos');
    });

    it('keeps the chat report for reviews of the document itself', () => {
        const prompt = agentPrompt();

        expect(prompt).toContain('Informe SOBRE EL DOCUMENTO');
        expect(prompt).toContain('responde con el informe en el chat');
    });

    it('no longer routes every "informe" to the chat', () => {
        const prompt = agentPrompt();

        expect(prompt).not.toContain('Si el usuario pide revisar, auditar o analizar sin pedir cambios, no edites el documento: responde con el informe.');
    });

    it('applies the same rule in an IEEE 830 document', () => {
        const prompt = agentPrompt({ documentFormat: 'ieee830' });

        expect(prompt).toContain('## Informes: documento o chat');
        expect(prompt).toContain('colócalo donde menos la altere');
    });

    it('treats a report on a blank canvas as a document to create', () => {
        const prompt = agentPrompt({ hasDocument: false, blocks: [] });

        expect(prompt).toContain('un informe, reporte o texto sobre un tema también lo es');
    });

    it('review-only mode still answers in the chat without the topic rule', () => {
        const prompt = agentPrompt({ reviewOnly: true });

        expect(prompt).toContain('## Modo revisión');
        expect(prompt).not.toContain('## Informes: documento o chat');
    });
});
