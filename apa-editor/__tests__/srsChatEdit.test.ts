import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ snapshotVersion: vi.fn() }));
vi.mock('../src/lib/documentVersionStore', () => ({ snapshotVersion: mocks.snapshotVersion }));

import { handleSingleLoopInsertSrsTemplate } from '../src/lib/chat-edit/singleLoopToolHandlers';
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
