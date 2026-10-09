import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/document-ops/applyOps';
import { createResearchLedger } from '@/lib/chat-edit/researchLedger';
import { countWords, segmentWords } from '@/lib/textSegmentation';
import { auditInTextCitations, enforceParentheticalInTextCitations, findUnusedReferences } from '@/lib/citationCorrection';
import { isNoDateValue, noDateKeyVariants } from '@/lib/citationLocale';
import { validateFormatting } from '@/lib/formatValidation';
import { createAgentSessionOutputs, normalizePendingComments, runAgentSessionTool } from '@/lib/chat-edit/agentSessionTools';
import { normalizeMemoryCategory } from '@/lib/userMemory';
import { runGetDocumentStatsTool } from '@/lib/chat-edit/localDocumentTools';
import { extractRelevantPassages } from '@/lib/searchService';
import { buildApaFromCrossRef } from '@/lib/referenceTools';
import { editResultIsPartial } from '@/lib/chat-edit/agentLoop';

describe('applyOps con encabezados en escrituras no latinas', () => {
    const greek = () => [
        { id: 'h1', type: 'Heading1', text: 'Εισαγωγή' },
        { id: 'p1', type: 'Paragraph', text: 'Πρώτη παράγραφος.' },
        { id: 'h2', type: 'Heading1', text: 'Μέθοδος' },
        { id: 'p2', type: 'Paragraph', text: 'Δεύτερη παράγραφος.' },
    ];

    it('inserta tras la sección pedida y no tras el primer encabezado no latino', () => {
        const result = applyOps(greek(), [
            { op: 'insert_after_section', heading: 'Μέθοδος', blocks: [{ type: 'Paragraph', text: 'Νέο κείμενο.' }] },
        ]);
        expect(result.blocks.map((block: any) => block.text)).toEqual([
            'Εισαγωγή', 'Πρώτη παράγραφος.', 'Μέθοδος', 'Δεύτερη παράγραφος.', 'Νέο κείμενο.',
        ]);
    });

    it('expect_text en chino o cirílico protege un bloque que cambió', () => {
        const blocks = [{ id: 'p1', type: 'Paragraph', text: '这是第一段。' }];
        const blocked = applyOps(blocks, [{ op: 'delete', id: 'p1', expect_text: 'Совсем другой текст' }]);
        expect(blocked.blocks).toHaveLength(1);
        const allowed = applyOps(blocks, [{ op: 'delete', id: 'p1', expect_text: '第一段' }]);
        expect(allowed.blocks).toHaveLength(0);
    });
});

describe('segmentación de palabras independiente del idioma', () => {
    it('cuenta igual que antes el texto con espacios y segmenta el texto CJK', () => {
        expect(countWords('El ciclo del agua, explicado.')).toBe(5);
        expect(countWords('人工智能正在改变世界')).toBeGreaterThan(1);
    });

    it('conserva códigos con guion y separa por letras de cualquier escritura', () => {
        expect(segmentWords('lsc-54 Привет мир', { keepHyphens: true })).toEqual(['lsc-54', 'Привет', 'мир']);
    });
});

describe('researchLedger en varios idiomas', () => {
    it('registra y agrupa búsquedas en ruso, japonés y francés', () => {
        const ledger = createResearchLedger();
        ledger.recordSearch('нейронные сети распознавание жестов');
        ledger.recordSearch('нейронные сети распознавание жестов 2023');
        ledger.recordSearch('手話認識 ニューラルネットワーク');
        ledger.recordSearch('reconnaissance de la langue des signes');
        const memo = ledger.takeMemo();
        expect(memo).toContain('(2 búsquedas)');
        expect(memo).toContain('手話認識');
        expect(memo).toContain('reconnaissance de la langue des signes');
    });
});

describe('motor de citas multilingüe', () => {
    const reference = (author: string, year: string) => ({ type: 'Reference', metadata: { author, year } });

    it('empareja conjunciones de otros idiomas entre dos autores', () => {
        for (const [text, author] of [
            ['Dupont et Martin (2020) le montrent.', 'Dupont, J., & Martin, P.'],
            ['Müller und Öztürk (2019) zeigen es.', 'Müller, K., & Öztürk, A.'],
            ['García y López (2021) lo muestran.', 'García, M., & López, R.'],
        ]) {
            const result = auditInTextCitations([{ type: 'Paragraph', text }, reference(author, text.match(/\d{4}/)![0])]);
            expect(result.unmatchedCitations, text).toBe(0);
            expect(result.matchedCitations, text).toBe(1);
        }
    });

    it('reconoce autores con mayúsculas fuera del español y «sin fecha» en otras lenguas', () => {
        const blocks = [
            { type: 'Paragraph', text: 'Selon (Çelik, 2021) et (Øster, o. J.), la tendance continue.' },
            reference('Çelik, E.', '2021'),
            reference('Øster, L.', 's.f.'),
        ];
        const result = auditInTextCitations(blocks);
        expect(result.unmatchedCitations).toBe(0);
        expect(result.matchedCitations).toBe(2);
    });

    it('acepta s.f., n.d., s.d., o. J. y b.d. como el mismo «sin fecha»', () => {
        for (const value of ['s.f.', 'n.d.', 's.d.', 'o. J.', 'b.d.']) expect(isNoDateValue(value), value).toBe(true);
        expect(isNoDateValue('2020')).toBe(false);
        expect(noDateKeyVariants('oja')).toContain('sfa');
    });

    it('no toma «et al.» por la conjunción francesa', () => {
        const result = auditInTextCitations([
            { type: 'Paragraph', text: 'Como muestran (Smith et al., 2020).' },
            reference('Smith, J., Brown, K., & Lee, M.', '2020'),
        ]);
        expect(result.matchedCitations).toBe(1);
    });

    it('usa las citas declaradas por sourceId sin analizar el texto', () => {
        const blocks = [
            { type: 'Paragraph', text: 'Texte avec «Dupont 2020».', metadata: { presentation: { citations: [{ text: '«Dupont 2020»', sourceIds: ['dupont'] }] } } },
            { type: 'Reference', text: 'Dupont, J. (2020). Titre.', metadata: { sourceId: 'dupont', author: 'Dupont, J.', year: '2020' } },
            { type: 'Reference', text: 'Martin, P. (2019). Autre.', metadata: { sourceId: 'martin', author: 'Martin, P.', year: '2019' } },
        ];
        const audit = auditInTextCitations(blocks);
        expect(audit.totalCitations).toBe(1);
        expect(audit.matchedCitations).toBe(1);
        expect(findUnusedReferences(blocks).unusedReferences.map(ref => ref.blockIndex)).toEqual([2]);
        expect(enforceParentheticalInTextCitations(blocks).blocks[0]).toBe(blocks[0]);
    });

    it('señala un sourceId declarado sin referencia', () => {
        const audit = auditInTextCitations([
            { type: 'Paragraph', text: 'Text [1].', metadata: { presentation: { citations: [{ text: '[1]', sourceIds: ['nope'] }] } } },
        ]);
        expect(audit.unmatchedCitations).toBe(1);
        expect(audit.issues[0].reason).toContain('nope');
    });
});

describe('validación APA sin palabras de un idioma', () => {
    const apa = (blocks: any[]) => validateFormatting(blocks, { citationStyle: 'apa7', apaPaperType: 'student' });
    const codes = (blocks: any[]) => apa(blocks).issues.map(issue => issue.code);

    it('avisa del encabezado de introducción en francés o alemán', () => {
        for (const heading of ['Introduction', 'Einleitung']) {
            expect(codes([
                { type: 'TitlePage', metadata: { title: 'Étude' } },
                { type: 'Heading1', text: heading },
                { type: 'Paragraph', text: 'Contenu.' },
            ])).toContain('APA_INTRODUCTION_HEADING_REDUNDANT');
        }
    });

    it('no avisa cuando el primer encabezado repite el título o declara otro rol', () => {
        expect(codes([
            { type: 'TitlePage', metadata: { title: 'Étude des marées' } },
            { type: 'Heading1', text: 'Étude des marées' },
            { type: 'Paragraph', text: 'Contenu.' },
        ])).not.toContain('APA_INTRODUCTION_HEADING_REDUNDANT');
        expect(codes([
            { type: 'TitlePage', metadata: { title: 'Étude' } },
            { type: 'Heading1', text: 'Méthode', metadata: { role: 'method' } },
            { type: 'Paragraph', text: 'Contenu.' },
        ])).not.toContain('APA_INTRODUCTION_HEADING_REDUNDANT');
    });

    it('acepta localizadores de otros idiomas y detecta comillas «» y „“', () => {
        const withLocator = (text: string) => codes([
            { type: 'TitlePage', metadata: { title: 'T' } },
            { type: 'Paragraph', text },
            { type: 'Reference', metadata: { author: 'Dupont, J.', year: '2020' }, text: 'Dupont, J. (2020). Titre.' },
        ]);
        expect(withLocator('Il écrit «la mer monte» (Dupont, 2020, p. 12).')).not.toContain('APA_QUOTE_LOCATOR_MISSING');
        expect(withLocator('Escribe «el mar sube» (Dupont, 2020, párr. 3).')).not.toContain('APA_QUOTE_LOCATOR_MISSING');
        expect(withLocator('Er schreibt „das Meer steigt“ (Dupont, 2020, S. 12).')).not.toContain('APA_QUOTE_LOCATOR_MISSING');
        expect(withLocator('Il écrit «la mer monte» (Dupont, 2020).')).toContain('APA_QUOTE_LOCATOR_MISSING');
    });
});

describe('herramientas que dejan la decisión al modelo', () => {
    it('remember_preference guarda la categoría elegida por el modelo', () => {
        const outputs = createAgentSessionOutputs();
        runAgentSessionTool({ name: 'remember_preference', args: { key: 'université', value: 'Sorbonne', category: 'project_fact' } }, outputs);
        expect(outputs.memory).toEqual([{ key: 'université', value: 'Sorbonne', category: 'project_fact' }]);
        expect(normalizeMemoryCategory('cualquier cosa')).toBe('preference');
    });

    it('read_comments entrega los comentarios pendientes con sus ids', () => {
        const pending = normalizePendingComments([
            { id: 'c1', text: 'Falta fuente', blockIndices: [2], selection: 'dato', status: 'pending' },
            { id: 'c2', text: 'Hecho', blockIndices: [1], selection: '', status: 'completed' },
        ]);
        const result = runAgentSessionTool({ name: 'read_comments', args: {} }, createAgentSessionOutputs(), pending);
        expect(result).toContain('"id":"c1"');
        expect(result).not.toContain('c2');
        expect(runAgentSessionTool({ name: 'read_comments', args: {} }, createAgentSessionOutputs())).toContain('No hay comentarios');
    });

    it('get_document_stats informa del idioma declarado o pide declararlo', () => {
        const declared = runGetDocumentStatsTool([
            { type: 'TitlePage', metadata: { title: 'Titre', documentPresentation: { locale: 'fr-FR' } } },
            { type: 'Paragraph', text: 'Bonjour.' },
        ]);
        expect(declared).toContain('fr-FR');
        expect(runGetDocumentStatsTool([{ type: 'Paragraph', text: 'Hola.' }])).toContain('declara metadata.documentPresentation.locale');
    });
});

describe('otros caminos sin listas de palabras', () => {
    it('encuentra pasajes de una consulta en chino', () => {
        const text = '这是一个关于天气的段落，内容很长很长很长。\n人工智能正在改变教育领域的教学方式和学习体验。';
        expect(extractRelevantPassages(text, '人工智能 教育')).toContain('人工智能');
    });

    it('CrossRef sin autor pone el título en la posición del autor', () => {
        const reference = buildApaFromCrossRef({ type: 'journal-article', title: ['Rapport annuel'], issued: { 'date-parts': [[2022]] }, 'container-title': ['Revue'] });
        expect(reference.startsWith('Rapport annuel. (2022).')).toBe(true);
        expect(reference).not.toMatch(/desconocido|Sin título/);
    });

    it('una edición parcial se detecta por el resumen y no por el texto citado del documento', () => {
        expect(editResultIsPartial('edit_document', 'EDICION PARCIAL: 1/2 operaciones se aplicaron.')).toBe(true);
        expect(editResultIsPartial('edit_document', 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.\n\nRESULTADO: 1. modify: applied - bloque "la propuesta fue rechazada"')).toBe(false);
    });
});

describe('fix_merged_words solo para proveedores que pegan palabras', () => {
    it('se ofrece con zai y deepseek, no con Codex, Claude ni Gemini', async () => {
        const { getAvailableToolDeclarations } = await import('@/lib/chat-edit/plannerToolDeclarations');
        const has = (provider: string) => getAvailableToolDeclarations({ provider }).some(tool => tool.name === 'fix_merged_words');
        expect(has('zai')).toBe(true);
        expect(has('deepseek')).toBe(true);
        for (const provider of ['openai-codex', 'claude-code', 'gemini-api', 'github-copilot']) expect(has(provider), provider).toBe(false);
    });
});
