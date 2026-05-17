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
        expect(prompt).toContain('BARRIDO COMPLETADO CON LIMITACIONES');
        expect(prompt).toContain('No escribas que todas las referencias cumplen APA 7');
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
        expect(prompt).toContain('audit_all_links/check_link_connectivity solo prueban conectividad HTTP');
        expect(prompt).toContain('No validan APA 7');
        expect(prompt).toContain('barrido con limitaciones');
        expect(prompt).toContain('No afirmes que todas las referencias son correctas en APA 7');
        expect(prompt).toContain('**Referencia completa:**');
        expect(prompt).toContain('**Citas localizadas:**');
        expect(prompt).toContain('No cierres con solo conteos o resumen narrativo');
        expect(prompt).toContain('promesas de acciones futuras');
        expect(prompt).toContain('REEMPLAZO DE FUENTES');
        expect(prompt).toContain('no repitas web_search indefinidamente');
    });

    it('single-loop editor prompt requires approved-plan compliance reporting', async () => {
        const { buildMainEditorPrompt } = await import('../src/lib/prompts');

        const prompt = buildMainEditorPrompt({
            webContext: '',
            verifyContext: '',
            doiContext: '',
            skillContext: '',
            longFormContext: '',
            longFormDraftContext: '',
            intentMessage: 'EJECUCION DE PLAN APROBADO POR EL USUARIO.\nPlan aprobado:\nInsertar seccion financiera.',
            effectiveMessage: 'EJECUCION DE PLAN APROBADO POR EL USUARIO.\nPlan aprobado:\nInsertar seccion financiera.',
            hasDocument: true,
            sectionInfo: null,
            editScope: 'full',
            blocksJson: null,
            blocks: [{ type: 'Paragraph', text: 'Documento de prueba.' }],
            agentRole: 'writer',
            documentToolContext: '',
            referenceContentContext: '',
            executionEvidenceContext: '',
            singleLoopMode: true,
            reviewOnly: false,
        } as any);

        expect(prompt).toContain('PLAN APROBADO');
        expect(prompt).toContain('ejecuta el plan sin volver a pedir permiso');
        expect(prompt).toContain('compara contra el plan');
        expect(prompt).toContain('**Cumplimiento del plan aprobado**');
        expect(prompt).toContain('pendientes/no verificables');
    });

    it('tool metadata distinguishes link connectivity from APA reference validation', async () => {
        const tools = (await import('../src/config/tools.json')).default as Array<{ name: string; description: string }>;
        const auditLinks = tools.find(tool => tool.name === 'audit_all_links')?.description ?? '';
        const checkLink = tools.find(tool => tool.name === 'check_link_connectivity')?.description ?? '';
        const verifyReference = tools.find(tool => tool.name === 'verify_reference_content_APA7')?.description ?? '';
        const batchReferences = tools.find(tool => tool.name === 'fetch_batch_references')?.description ?? '';

        expect(auditLinks.toLowerCase()).toContain('sólo');
        expect(auditLinks).toContain('conectividad HTTP');
        expect(auditLinks).toContain('no valida formato APA 7');
        expect(checkLink).toContain('NO lee el contenido');
        expect(verifyReference).toContain('cobertura parcial');
        expect(batchReferences).toContain('continuar con startIndex/limit');
    });

    it('editor prompt and tools expose specialized Word APA reference types', async () => {
        const { buildMainEditorPrompt } = await import('../src/lib/prompts');
        const tools = (await import('../src/config/tools.json')).default as Array<{ name: string; description: string }>;

        const prompt = buildMainEditorPrompt({
            webContext: '',
            verifyContext: '',
            doiContext: '',
            skillContext: '',
            longFormContext: '',
            longFormDraftContext: '',
            intentMessage: 'Corrige referencias especializadas',
            effectiveMessage: 'Corrige referencias especializadas',
            hasDocument: true,
            sectionInfo: null,
            editScope: 'references',
            blocksJson: null,
            blocks: [{ type: 'Reference', text: 'Example. (2024). Title. https://example.com' }],
            agentRole: 'writer',
        } as any);
        const correctReferences = tools.find(tool => tool.name === 'correct_references')?.description ?? '';

        for (const expected of ['ConferenceProceedings', 'Patent', 'Case', 'ElectronicSource', 'Film', 'Art', 'Interview']) {
            expect(prompt).toContain(expected);
            expect(correctReferences).toContain(expected);
        }
        for (const expectedField of ['conferenceName', 'patentNumber', 'court', 'medium', 'productionCompany', 'version']) {
            expect(prompt).toContain(expectedField);
            expect(correctReferences).toContain(expectedField);
        }
    });

    it('reference skills teach the same specialized SourceType vocabulary', async () => {
        const { findSkill } = await import('../src/lib/skills');
        const skills = [
            findSkill('internal_structurer_actor')?.body ?? '',
            findSkill('internal_structurer_evaluator')?.body ?? '',
            findSkill('internal_reference_corrector')?.body ?? '',
            findSkill('internal_specialized_references')?.body ?? '',
        ].join('\n');

        for (const expected of ['APASeventhEdition.xsl', 'ConferenceProceedings', 'Patent', 'Case', 'ElectronicSource', 'Art']) {
            expect(skills).toContain(expected);
        }
        for (const expectedField of ['conferenceName', 'patentNumber', 'court', 'medium', 'productionCompany']) {
            expect(skills).toContain(expectedField);
        }
    });
});
