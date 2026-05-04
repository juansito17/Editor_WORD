import { describe, expect, it } from 'vitest';

describe('reference evidence prompt rules', () => {
    it('planning prompt distinguishes document reading from external reference reading', async () => {
        const { buildPlanningPrompt } = await import('../src/lib/prompts');

        const prompt = buildPlanningPrompt(
            'Si leiste el contenido de las referencias? a unas en chino y ruso tambien',
            'Documento de prueba',
            '',
            '',
            [],
            [],
            180,
            undefined,
            false,
            [],
        );

        expect(prompt).toContain('HONESTIDAD DE EVIDENCIA');
        expect(prompt).toContain('search_document, grep_search y read_blocks SOLO leen el documento cargado');
        expect(prompt).toContain('verify_reference_content_APA7 o fetch_batch_references');
        expect(prompt).toContain('chino, ruso, cirilico, hanzi');
        expect(prompt).toContain('COBERTURA TOTAL');
        expect(prompt).toContain('busca en internet cada referencia');
        expect(prompt).toContain('Esta prohibido responder solo con conteos o resumen narrativo');
        expect(prompt).toContain('promesas de acciones futuras');
        expect(prompt).toContain('REEMPLAZO DE FUENTES');
        expect(prompt).toContain('No hagas busquedas indefinidas intentando encontrar equivalentes perfectos');
    });

    it('single-loop editor prompt forbids claiming external reading from local inspection tools', async () => {
        const { buildMainEditorPrompt } = await import('../src/lib/prompts');

        const prompt = buildMainEditorPrompt({
            webContext: '',
            verifyContext: '',
            doiContext: '',
            skillContext: '',
            longFormContext: '',
            longFormDraftContext: '',
            intentMessage: 'Si leiste el contenido de las referencias?',
            effectiveMessage: 'Si leiste el contenido de las referencias?',
            hasDocument: true,
            sectionInfo: null,
            editScope: 'references',
            blocksJson: null,
            blocks: [{ type: 'Reference', text: 'Example. (2024). Title. https://example.com' }],
            agentRole: 'writer',
            documentToolContext: '',
            referenceContentContext: '',
            executionEvidenceContext: '',
            singleLoopMode: true,
            reviewOnly: false,
        } as any);

        expect(prompt).toContain('HONESTIDAD DE EVIDENCIA');
        expect(prompt).toContain('No digas que leiste contenido externo');
        expect(prompt).toContain('verify_reference_content_APA7');
        expect(prompt).toContain('fetch_batch_references');
        expect(prompt).toContain('COBERTURA TOTAL');
        expect(prompt).toContain('**Referencia completa:**');
        expect(prompt).toContain('**Citas localizadas:**');
        expect(prompt).toContain('No cierres con solo conteos o resumen narrativo');
        expect(prompt).toContain('promesas de acciones futuras');
        expect(prompt).toContain('REEMPLAZO DE FUENTES');
        expect(prompt).toContain('no repitas web_search indefinidamente');
    });
});
