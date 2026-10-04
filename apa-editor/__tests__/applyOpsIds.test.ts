import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/document-ops/applyOps';
import { createBlockId, ensureBlockIds, findBlockIndexById } from '@/lib/blockIds';

const doc = () => [
    { id: 'h1', type: 'Heading1', text: 'Introducción' },
    { id: 'p1', type: 'Paragraph', text: 'Primer párrafo sobre el tema.' },
    { id: 'p2', type: 'Paragraph', text: 'Segundo párrafo con otra idea.' },
    { id: 'h2', type: 'Heading1', text: 'Método' },
    { id: 'p3', type: 'Paragraph', text: 'Tercer párrafo del método.' },
];

describe('blockIds', () => {
    it('asigna ids únicos a los bloques que no tienen y conserva los válidos', () => {
        const blocks = [{ type: 'Paragraph', text: 'a' }, { id: 'keep', type: 'Paragraph', text: 'b' }, { id: 'keep', type: 'Paragraph', text: 'c' }];
        const withIds = ensureBlockIds(blocks);
        const ids = withIds.map((block: any) => block.id);
        expect(new Set(ids).size).toBe(3);
        expect(ids[1]).toBe('keep');
        expect(ids[0]).toMatch(/^b-/);
        expect(ids[2]).not.toBe('keep');
        // los bloques originales no se mutan
        expect((blocks[0] as any).id).toBeUndefined();
    });

    it('deriva los ids del contenido: el mismo documento produce los mismos ids en cada petición', () => {
        const make = () => [
            { type: 'Paragraph', text: 'igual' },
            { type: 'Paragraph', text: 'igual' },
            { type: 'Heading1', text: 'Título' },
        ];
        const first = ensureBlockIds(make()).map((block: any) => block.id);
        const second = ensureBlockIds(make()).map((block: any) => block.id);
        expect(first).toEqual(second);
        expect(new Set(first).size).toBe(3);
    });

    it('un id derivado nunca le quita su id a un bloque que ya lo tenía más adelante', () => {
        const [probe] = ensureBlockIds([{ type: 'Paragraph', text: 'x' }]) as any[];
        const result = ensureBlockIds([{ type: 'Paragraph', text: 'x' }, { id: probe.id, type: 'Heading1', text: 'otro' }]) as any[];
        expect(result[1].id).toBe(probe.id);
        expect(result[0].id).not.toBe(probe.id);
    });

    it('devuelve la misma instancia cuando todos los bloques ya tienen id', () => {
        const blocks = doc();
        expect(ensureBlockIds(blocks)).toBe(blocks);
    });

    it('createBlockId evita colisiones y findBlockIndexById localiza el bloque', () => {
        const taken = new Set(['b-aaaaaaaa']);
        expect(taken.has(createBlockId(taken))).toBe(false);
        expect(findBlockIndexById(doc(), 'p2')).toBe(2);
        expect(findBlockIndexById(doc(), 'nope')).toBe(-1);
        expect(findBlockIndexById(doc(), undefined)).toBe(-1);
    });
});

describe('applyOps con ids estables', () => {
    it('modify e id siguen apuntando al mismo bloque aunque otras ops desplacen los índices', () => {
        const result = applyOps(doc(), [
            { op: 'delete', id: 'p1' },
            { op: 'insert', afterId: 'h1', block: { type: 'Paragraph', text: 'Nuevo' } },
            { op: 'modify', id: 'p3', block: { type: 'Paragraph', text: 'Tercero reescrito.' } },
        ]);
        expect(result.blocks.map((block: any) => block.text)).toEqual([
            'Introducción', 'Nuevo', 'Segundo párrafo con otra idea.', 'Método', 'Tercero reescrito.',
        ]);
        expect(result.results.every(entry => entry.status === 'applied')).toBe(true);
    });

    it('modify conserva el id del bloque aunque el modelo reenvíe otro', () => {
        const result = applyOps(doc(), [
            { op: 'modify', id: 'p1', block: { id: 'otro', type: 'Paragraph', text: 'Cambiado.' } },
        ]);
        expect(result.blocks[1]).toMatchObject({ id: 'p1', text: 'Cambiado.' });
    });

    it('un id inexistente falla cerrado y conserva el documento', () => {
        const original = doc();
        const result = applyOps(original, [{ op: 'delete', id: 'fantasma' }]);
        expect(result.blocks).toHaveLength(original.length);
        expect(result.results[0]).toMatchObject({ op: 'delete', status: 'failed' });
        expect(result.results[0].message).toContain('fantasma');
    });

    it('insert con beforeId inserta justo antes del bloque indicado', () => {
        const result = applyOps(doc(), [{ op: 'insert', beforeId: 'h2', block: { id: 'nuevo', type: 'Paragraph', text: 'Antes del método' } }]);
        expect(result.blocks[3]).toMatchObject({ id: 'nuevo' });
        expect(result.blocks[4]).toMatchObject({ id: 'h2' });
    });

    it('un id repetido en un insert recibe un id nuevo y se avisa', () => {
        const result = applyOps(doc(), [{ op: 'insert', afterId: 'p1', block: { id: 'p2', type: 'Paragraph', text: 'Duplicado' } }]);
        const ids = result.blocks.map((block: any) => block.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(result.warnings.join(' ')).toContain('ya existe');
    });

    it('move por id con afterId y beforeId deja el bloque en el sitio pedido', () => {
        const after = applyOps(doc(), [{ op: 'move', id: 'p1', afterId: 'p3' }]);
        expect(after.blocks.map((block: any) => block.id)).toEqual(['h1', 'p2', 'h2', 'p3', 'p1']);
        const before = applyOps(doc(), [{ op: 'move', id: 'p3', beforeId: 'p1' }]);
        expect(before.blocks.map((block: any) => block.id)).toEqual(['h1', 'p3', 'p1', 'p2', 'h2']);
    });

    it('move por id no usa el bloque que estaba originalmente en ese índice', () => {
        const result = applyOps(doc(), [
            { op: 'delete', id: 'h1' },
            { op: 'move', id: 'p3', afterId: 'p1' },
        ]);
        expect(result.blocks.map((block: any) => block.id)).toEqual(['p1', 'p3', 'p2', 'h2']);
    });

    it('las secciones se pueden direccionar por id del encabezado', () => {
        const deleted = applyOps(doc(), [{ op: 'delete_section', headingId: 'h1' }]);
        expect(deleted.blocks.map((block: any) => block.id)).toEqual(['h2', 'p3']);

        const moved = applyOps(doc(), [{ op: 'move_section', headingId: 'h2', beforeHeadingId: 'h1' }]);
        expect(moved.blocks.map((block: any) => block.id)).toEqual(['h2', 'p3', 'h1', 'p1', 'p2']);

        const inserted = applyOps(doc(), [{ op: 'insert_after_section', headingId: 'h1', blocks: [{ type: 'Paragraph', text: 'Fin de intro' }] }]);
        expect(inserted.blocks[3]).toMatchObject({ text: 'Fin de intro' });
    });

    it('patch_text con index fijo se reindexa tras un delete previo', () => {
        const result = applyOps(doc(), [
            { op: 'delete', index: 0 },
            { op: 'patch_text', index: 4, search: 'del método', replace: 'del estudio' },
        ]);
        expect(result.blocks[result.blocks.length - 1]).toMatchObject({ id: 'p3', text: 'Tercer párrafo del estudio.' });
    });
});

describe('applyOps — guardas de objetivo', () => {
    it('expect_text protege contra un bloque que cambió desde la lectura', () => {
        const result = applyOps(doc(), [
            { op: 'modify', id: 'p1', expect_text: 'texto que ya no está', block: { type: 'Paragraph', text: 'X' } },
        ]);
        expect(result.blocks[1].text).toBe('Primer párrafo sobre el tema.');
        expect(result.results[0].status).toBe('skipped');
        expect(result.results[0].message).toContain('cambió desde que lo leíste');
    });

    it('expect_text coincidente permite la edición y también protege los delete', () => {
        const ok = applyOps(doc(), [{ op: 'delete', id: 'p1', expect_text: 'primer párrafo' }]);
        expect(ok.blocks).toHaveLength(4);
        const blocked = applyOps(doc(), [{ op: 'delete', id: 'p1', expect_text: 'otra cosa' }]);
        expect(blocked.blocks).toHaveLength(5);
    });

    it('patch_text sin objetivo explícito rechaza una frase presente en varios bloques', () => {
        const result = applyOps(doc(), [{ op: 'patch_text', search: 'párrafo', replace: 'apartado' }]);
        expect(result.blocks.map((block: any) => block.text)).toEqual(doc().map(block => block.text));
        expect(result.results[0].status).toBe('failed');
        expect(result.results[0].message).toContain('aparece en 3 bloques');
        expect(result.results[0].message).toContain('id=p1');
    });

    it('patch_text con id elige el bloque aunque la frase se repita', () => {
        const result = applyOps(doc(), [{ op: 'patch_text', id: 'p2', search: 'párrafo', replace: 'apartado' }]);
        expect(result.blocks[2].text).toBe('Segundo apartado con otra idea.');
        expect(result.blocks[1].text).toBe('Primer párrafo sobre el tema.');
    });

    it('replace_text también rechaza una frase ambigua', () => {
        const result = applyOps(doc(), [{ op: 'replace_text', search: 'párrafo', block: { type: 'Paragraph', text: 'x' } }]);
        expect(result.results[0].status).toBe('failed');
        expect(result.blocks).toHaveLength(5);
    });

    it('una frase única sigue funcionando sin id ni índice', () => {
        const result = applyOps(doc(), [{ op: 'patch_text', search: 'otra idea', replace: 'una idea distinta' }]);
        expect(result.blocks[2].text).toBe('Segundo párrafo con una idea distinta.');
        expect(result.results[0].status).toBe('applied');
    });
});

describe('applyOps — update_metadata', () => {
    it('fusiona metadata en profundidad, elimina claves con null y no toca el texto', () => {
        const blocks = [{ id: 'a', type: 'Paragraph', text: 'Texto', metadata: { presentation: { align: 'left', spacing: 1 }, keep: true } }];
        const result = applyOps(blocks, [
            { op: 'update_metadata', id: 'a', metadata: { presentation: { align: 'center', spacing: null }, extra: 1 } },
        ]);
        expect(result.blocks[0]).toEqual({
            id: 'a', type: 'Paragraph', text: 'Texto',
            metadata: { presentation: { align: 'center' }, keep: true, extra: 1 },
        });
        expect(result.results[0].status).toBe('applied');
    });

    it('aplica el mismo cambio a varios ids y puede reetiquetar el tipo', () => {
        const result = applyOps(doc(), [
            { op: 'update_metadata', ids: ['p1', 'p2'], type: 'BlockQuote', metadata: { lang: 'es' } },
        ]);
        expect(result.blocks[1]).toMatchObject({ type: 'BlockQuote', metadata: { lang: 'es' } });
        expect(result.blocks[2]).toMatchObject({ type: 'BlockQuote', metadata: { lang: 'es' } });
        expect(result.blocks[4]).toMatchObject({ type: 'Paragraph' });
    });

    it('falla cerrado sin cambios declarados o con ids inexistentes', () => {
        expect(applyOps(doc(), [{ op: 'update_metadata', id: 'p1' }]).results[0].status).toBe('failed');
        const missing = applyOps(doc(), [{ op: 'update_metadata', ids: ['p1', 'zzz'], metadata: { a: 1 } }]);
        expect(missing.results[0].status).toBe('failed');
        expect(missing.blocks[1]).not.toHaveProperty('metadata');
    });

    it('expect_type impide actualizar un bloque de otro tipo', () => {
        const result = applyOps(doc(), [{ op: 'update_metadata', id: 'h1', expect_type: 'Paragraph', metadata: { a: 1 } }]);
        expect(result.results[0].status).toBe('skipped');
    });
});

describe('applyOps — citas declaradas con posición', () => {
    const TEXT = 'Intro corta. Según Smith (Smith, 2020) hay efecto. Otro (Lee, 2019) cierre.';
    const block = () => ({
        id: 'c1',
        type: 'Paragraph',
        text: TEXT,
        metadata: {
            presentation: {
                citations: [
                    { text: '(Smith, 2020)', sourceIds: ['smith'], start: TEXT.indexOf('(Smith, 2020)') },
                    { text: '(Lee, 2019)', sourceIds: ['lee'], start: TEXT.indexOf('(Lee, 2019)') },
                ],
            },
        },
    });
    const spanOk = (patched: any) => patched.metadata.presentation.citations.every(
        (citation: any) => patched.text.slice(citation.start, citation.start + citation.text.length) === citation.text,
    );

    it('desplaza las posiciones posteriores cuando un parche alarga el texto previo', () => {
        const result = applyOps([block()], [{ op: 'patch_text', id: 'c1', search: 'Intro corta.', replace: 'Introducción mucho más larga.' }]);
        expect(spanOk(result.blocks[0])).toBe(true);
    });

    it('no toca las citas anteriores al cambio y desplaza solo las posteriores', () => {
        const before = block();
        const result = applyOps([before], [{ op: 'patch_text', id: 'c1', search: 'hay efecto', replace: 'hay un efecto medible' }]);
        const [smith, lee]: any[] = (result.blocks[0] as any).metadata.presentation.citations;
        expect(smith.start).toBe(before.metadata.presentation.citations[0].start);
        expect(lee.start).toBe(before.metadata.presentation.citations[1].start + ('hay un efecto medible'.length - 'hay efecto'.length));
        expect(spanOk(result.blocks[0])).toBe(true);
    });

    it('si el parche cambia el propio literal de la cita, la posición sigue apuntando al literal nuevo', () => {
        const result = applyOps([block()], [{ op: 'patch_text', id: 'c1', search: '(Smith, 2020)', replace: '(Smith, 2021)' }]);
        const [smith]: any[] = (result.blocks[0] as any).metadata.presentation.citations;
        expect(smith.text).toBe('(Smith, 2021)');
        expect(spanOk(result.blocks[0])).toBe(true);
    });

    it('si el literal desaparece del sitio indicado, descarta la posición en vez de dejarla apuntando a otro texto', () => {
        const result = applyOps([block()], [{ op: 'patch_text', id: 'c1', search: 'Según Smith (Smith, 2020) hay', replace: 'Hay' }]);
        const [smith]: any[] = (result.blocks[0] as any).metadata.presentation.citations;
        expect(smith.start).toBeUndefined();
    });
});
