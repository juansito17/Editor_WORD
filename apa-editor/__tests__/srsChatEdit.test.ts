import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ snapshotVersion: vi.fn() }));
vi.mock('../src/lib/documentVersionStore', () => ({ snapshotVersion: mocks.snapshotVersion }));

import { handleSingleLoopAddSrsRequirement, handleSingleLoopInsertSrsTemplate } from '../src/lib/chat-edit/singleLoopToolHandlers';
import { applyOps } from '../src/lib/document-ops/applyOps';
import { resolveCreationFallback } from '../src/lib/chat-edit/singleLoopFinalResponse';
import { shouldSeedSrsTemplate } from '../src/lib/chat-edit/singleLoopRouteRunner';
import { buildSrsSkeleton, SRS_SECTIONS } from '../src/lib/srsTemplate';

const info = () => {};

describe('SRS en el flujo de edición por chat', () => {
    describe('insert_srs_template', () => {
        it('inserta la plantilla completa en un lienzo vacío con los datos del usuario', () => {
            const result = handleSingleLoopInsertSrsTemplate({
                callArgs: { projectName: 'Plataforma', revision: '0.2', author: 'Ana' },
                blocks: [],
                sessionId: 'srs-empty',
                snapshotMessage: 'plantilla',
                info,
            });

            expect(result.modified).toBe(true);
            expect(result.blocks[0].type).toBe('TitlePage');
            expect(result.blocks[0].metadata).toMatchObject({ project: 'Plataforma', revision: '0.2', author: 'Ana' });
            expect(result.blocks.some(block => block.metadata?.srsSection === 'functional-requirements')).toBe(true);
            expect(result.message).toContain('Plantilla IEEE 830 insertada');
            // Nothing existed, so there is nothing to snapshot.
            expect(mocks.snapshotVersion).not.toHaveBeenCalled();
        });

        it('solo añade las secciones que faltan y no toca el contenido existente', () => {
            mocks.snapshotVersion.mockClear();
            const skeleton = buildSrsSkeleton();
            const withoutScope = skeleton.filter(block => block.metadata?.srsSection !== 'scope' && block.metadata?.srsSection !== 'scope-body');
            expect(withoutScope.length).toBeLessThan(skeleton.length);

            const result = handleSingleLoopInsertSrsTemplate({
                callArgs: {},
                blocks: withoutScope,
                sessionId: 'srs-partial',
                snapshotMessage: 'añadir secciones',
                info,
            });

            expect(result.modified).toBe(true);
            expect(result.message).toContain('scope');
            expect(result.blocks.some(block => block.metadata?.srsSection === 'scope')).toBe(true);
            // Existing blocks are preserved by reference and in order.
            const surviving = result.blocks.filter(block => withoutScope.includes(block));
            expect(surviving).toEqual(withoutScope);
            expect(mocks.snapshotVersion).toHaveBeenCalledWith('srs-partial', withoutScope, 'añadir secciones');
        });

        it('no modifica nada cuando la plantilla ya está completa', () => {
            mocks.snapshotVersion.mockClear();
            const blocks = buildSrsSkeleton();
            const result = handleSingleLoopInsertSrsTemplate({
                callArgs: {},
                blocks,
                sessionId: 'srs-complete',
                snapshotMessage: 'nada',
                info,
            });

            expect(result.modified).toBe(false);
            expect(result.blocks).toBe(blocks);
            expect(mocks.snapshotVersion).not.toHaveBeenCalled();
        });

        it('antepone la plantilla a un documento sin estructura SRS sin perder su contenido', () => {
            const existing = [
                { type: 'Heading1', text: 'Notas', metadata: {} },
                { type: 'Paragraph', text: 'Contenido previo del usuario.' },
            ];
            const result = handleSingleLoopInsertSrsTemplate({
                callArgs: {},
                blocks: existing,
                sessionId: 'srs-foreign',
                snapshotMessage: 'antes',
                info,
            });

            expect(result.modified).toBe(true);
            expect(result.blocks.slice(-existing.length)).toEqual(existing);
            expect(result.blocks.length).toBeGreaterThan(existing.length);
            expect(result.message).toContain('NO se modificó');
        });
    });

    describe('add_srs_requirement', () => {
        const add = (blocks: any[], callArgs: Record<string, unknown>) => handleSingleLoopAddSrsRequirement({
            callArgs, blocks, sessionId: 'srs-req', snapshotMessage: 'requisito', info,
        });
        const requirementIds = (blocks: any[]) => blocks.filter(block => block.metadata?.srsRequirement).map(block => block.metadata.srsRequirement.id);

        it('inserta título + tabla + descripción consecutivos tras el último requisito funcional', () => {
            mocks.snapshotVersion.mockClear();
            const skeleton = buildSrsSkeleton();
            const first = add(skeleton, { id: 'RF-02', name: 'Control de existencias', description: 'El sistema alertará cuando el stock baje del mínimo.\n\nLa alerta se envía al bodeguero.', priority: 'high' });

            expect(first.modified).toBe(true);
            expect(mocks.snapshotVersion).toHaveBeenCalledWith('srs-req', skeleton, 'requisito');
            const second = add(first.blocks, { id: 'RF-03', name: 'Órdenes de compra', description: 'El sistema generará órdenes de compra.' });

            expect(requirementIds(second.blocks)).toEqual(['RF-01', 'RF-02', 'RF-03']);
            const at = second.blocks.findIndex(block => block.metadata?.srsRequirement?.id === 'RF-03');
            expect(second.blocks[at - 1]).toMatchObject({ type: 'Heading3', text: 'Órdenes de compra' });
            expect(second.blocks[at + 1]).toMatchObject({ type: 'Paragraph', text: 'El sistema generará órdenes de compra.' });
            // Everything that already existed keeps its relative order, and the next section still follows the last requirement.
            expect(second.blocks.filter(block => skeleton.includes(block))).toEqual(skeleton);
            const rf02 = first.blocks.findIndex(block => block.metadata?.srsRequirement?.id === 'RF-02');
            expect(first.blocks[rf02 + 1].text).toBe('El sistema alertará cuando el stock baje del mínimo.');
            expect(first.blocks[rf02 + 2].text).toBe('La alerta se envía al bodeguero.');
            expect(first.blocks[rf02 + 3].metadata?.srsSection).toBe('non-functional-requirements');
            // Declared, machine-readable data and the template's check boxes.
            expect(first.blocks[rf02].metadata.srsRequirement).toEqual({ id: 'RF-02', type: 'requirement', priority: 'high' });
            expect(first.blocks[rf02].text).toContain('☒ Alta/Esencial');
            expect(first.blocks[rf02].text).toContain('☒ Requisito');
            expect(first.message).toContain('RF-02');
        });

        it('no inventa fuente ni prioridad cuando el usuario no las dio', () => {
            const result = add(buildSrsSkeleton(), { id: 'RF-09', name: 'Reportes' });
            const table = result.blocks.find(block => block.metadata?.srsRequirement?.id === 'RF-09');
            expect(table.metadata.srsRequirement.priority).toBeUndefined();
            expect(table.text).toContain('[Completar]');
            expect(table.text).not.toContain('☒ Alta');
        });

        it('respeta afterId y rechaza ids repetidos, secciones ausentes y datos incompletos', () => {
            const skeleton = buildSrsSkeleton();
            const withTwo = add(add(skeleton, { id: 'RF-02', name: 'Segundo' }).blocks, { id: 'RF-03', name: 'Tercero' }).blocks;
            const between = add(withTwo, { id: 'RF-05', name: 'Intermedio', afterId: 'RF-02' });
            expect(requirementIds(between.blocks)).toEqual(['RF-01', 'RF-02', 'RF-05', 'RF-03']);

            const duplicate = add(withTwo, { id: 'RF-02', name: 'Otra vez' });
            expect(duplicate.modified).toBe(false);
            expect(duplicate.blocks).toBe(withTwo);
            expect(duplicate.message).toContain('Ya existe');

            expect(add(withTwo, { id: 'RF-07', name: 'X', afterId: 'RF-99' }).message).toContain('No existe el requisito RF-99');
            expect(add([{ type: 'Paragraph', text: 'Otro documento' }], { id: 'RF-01', name: 'X' }).message).toContain('insert_srs_template');
            expect(add(skeleton, { name: 'Sin id' }).modified).toBe(false);
            expect(add(skeleton, { id: 'RF-08' }).modified).toBe(false);
        });

        it('limpia corchetes del id y barras que romperían la tabla', () => {
            const result = add(buildSrsSkeleton(), { id: '[RF-04]', name: 'Alta | baja', source: 'Ana\nPérez' });
            const table = result.blocks.find(block => block.metadata?.srsRequirement?.id === 'RF-04');
            expect(table.text).toContain('| Número de requisito | RF-04 |');
            expect(table.text).toContain('Alta / baja');
            expect(table.text).toContain('Ana Pérez');
        });
    });

    describe('operaciones por título con numeración automática', () => {
        const blocks = [
            { type: 'Heading1', text: 'Introducción', metadata: { srsSection: 'introduction' } },
            { type: 'Heading2', text: 'Propósito', metadata: { srsSection: 'purpose' } },
            { type: 'Paragraph', text: 'Texto.' },
            { type: 'Heading2', text: 'Alcance', metadata: { srsSection: 'scope' } },
        ];
        const insertAfter = (heading: string) => applyOps(blocks, [{ op: 'insert_after_section', heading, blocks: [{ type: 'Paragraph', text: 'Nuevo' }] }]);

        it('acepta el título tal como se muestra, con su número automático, si identifica un único título', () => {
            const result = insertAfter('1.1 Propósito');
            expect(result.appliedCount).toBe(1);
            expect(result.blocks.map(block => block.text)).toEqual(['Introducción', 'Propósito', 'Texto.', 'Nuevo', 'Alcance']);
        });

        it('prefiere la coincidencia exacta y no adivina entre varios títulos', () => {
            const exact = applyOps([{ type: 'Heading1', text: '2020 Tendencias' }, { type: 'Heading1', text: 'Tendencias' }], [
                { op: 'insert_after_section', heading: '2020 Tendencias', blocks: [{ type: 'Paragraph', text: 'Nuevo' }] },
            ]);
            expect(exact.blocks.map(block => block.text)).toEqual(['2020 Tendencias', 'Nuevo', 'Tendencias']);

            const ambiguous = applyOps([{ type: 'Heading1', text: 'Alcance' }, { type: 'Heading2', text: 'Alcance' }], [
                { op: 'insert_after_section', heading: '1.2 Alcance', blocks: [{ type: 'Paragraph', text: 'Nuevo' }] },
            ]);
            expect(ambiguous.appliedCount).toBe(0);
            expect(ambiguous.warnings.join(' ')).toContain('no se encontró heading');
        });
    });

    describe('fallback de creación', () => {
        it('una SRS recibe el esqueleto determinista en vez de un informe con portada APA', () => {
            const result = resolveCreationFallback({
                documentFormat: 'ieee830',
                text: 'respuesta ininterpretable',
                request: 'Crea una SRS para mi proyecto',
                citations: [],
            });

            expect(result.blocks).toHaveLength(buildSrsSkeleton().length);
            expect(result.blocks[0].type).toBe('TitlePage');
            expect(result.explanation).toContain('IEEE 830');
            expect(JSON.stringify(result.blocks)).not.toContain('Instructor');
        });

        it('APA e IEEE conservan el fallback de siempre', () => {
            for (const documentFormat of ['apa7', 'ieee', undefined] as const) {
                const result = resolveCreationFallback({
                    documentFormat,
                    text: 'Informe sobre redes\nContenido.',
                    request: 'Crea un informe sobre redes',
                    citations: [],
                });
                expect(result.explanation).toBeUndefined();
                expect(JSON.stringify(result.blocks)).not.toContain('srsSection');
            }
        });
    });

    describe('siembra del esqueleto', () => {
        const base = {
            documentCreationRequested: true,
            hasDocument: false,
            reviewOnly: false,
            planOnly: false,
            citationStyle: 'apa7' as const,
        };

        it('siembra solo al crear una SRS sobre un lienzo vacío', () => {
            expect(shouldSeedSrsTemplate({ ...base, documentFormat: 'ieee830' })).toBe(true);
            expect(shouldSeedSrsTemplate({ ...base, documentFormat: 'apa7' })).toBe(false);
            expect(shouldSeedSrsTemplate({ ...base, documentFormat: 'ieee', citationStyle: 'ieee' })).toBe(false);
        });

        it('no siembra sobre un documento existente, en revisión ni en planificación', () => {
            const srs = { ...base, documentFormat: 'ieee830' as const };
            expect(shouldSeedSrsTemplate({ ...srs, hasDocument: true })).toBe(false);
            expect(shouldSeedSrsTemplate({ ...srs, documentCreationRequested: false })).toBe(false);
            expect(shouldSeedSrsTemplate({ ...srs, reviewOnly: true })).toBe(false);
            expect(shouldSeedSrsTemplate({ ...srs, planOnly: true })).toBe(false);
        });
    });

    it('el esqueleto declara cada sección de la plantilla con su id', () => {
        const ids = new Set(buildSrsSkeleton().map(block => block.metadata?.srsSection).filter(Boolean));
        for (const section of SRS_SECTIONS) expect(ids.has(section.id)).toBe(true);
    });
});
