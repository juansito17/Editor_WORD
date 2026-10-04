import { describe, expect, it } from 'vitest';
import { APA_REFERENCE_RULES } from '../src/lib/promptFragments';
import { buildSingleLoopInitialPrompt } from '../src/lib/chat-edit/singleLoopRuntime';

function agentPrompt(documentFormat?: 'ieee830') {
    return buildSingleLoopInitialPrompt({
        provider: 'gemini-api',
        intentMessage: 'Agrega las referencias de la documentación de Claude Code',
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
        documentFormat,
    });
}

describe('APA 7 references: retrieval formula', () => {
    it('forbids "Recuperado de" and limits the retrieval date to live sources', () => {
        expect(APA_REFERENCE_RULES).toContain('Nunca escribas «Recuperado de» ni «Retrieved from» antes de una URL');
        expect(APA_REFERENCE_RULES).toContain('wikis, perfiles y publicaciones de redes sociales');
    });

    it('keeps product documentation and undated pages out of the retrieval-date exception', () => {
        expect(APA_REFERENCE_RULES).toContain('NO la añadas en documentación de producto o ayuda en línea');
        expect(APA_REFERENCE_RULES).toContain('páginas sin fecha');
        expect(APA_REFERENCE_RULES).toContain('Ante la duda, termina en la URL');
    });

    it('shows an undated web page ending in the URL', () => {
        expect(APA_REFERENCE_RULES).toContain('Web sin fecha: [autor u organización literal]. ([marcador sin fecha]). *[título literal]*. [sitio literal]. [URL].');
    });

    it('reaches the agent in an APA document and in an IEEE 830 document', () => {
        for (const prompt of [agentPrompt(), agentPrompt('ieee830')]) {
            expect(prompt).toContain('URL SIN FÓRMULA DE RECUPERACIÓN');
            expect(prompt).toContain('NO la añadas en documentación de producto');
        }
    });
});
