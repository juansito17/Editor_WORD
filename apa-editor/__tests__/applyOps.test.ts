/**
 * Tests para diagnosticar pérdida de páginas/bloques al aplicar operaciones de la IA.
 *
 * Sospechosos:
 *  1. Bug de desplazamiento de índices en applyOps (ops secuenciales sobre array mutable)
 *  2. La IA devuelve `blocks` completos (legacy) en lugar de `ops` → path sin validación
 *  3. buildDocumentPromptContext no pasa los bloques numerados correctamente
 */
import { describe, it, expect, beforeEach } from 'vitest';

// Helpers para crear bloques de prueba
const blk = (id: string, type = 'Paragraph') => ({ type, text: id });
const doc = (n: number) => Array.from({ length: n }, (_, i) => blk(`bloque-${i}`));

describe('applyOps — operaciones básicas', () => {
    let applyOps: (...args: any[]) => any[];

    beforeEach(async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        applyOps = (...args: any[]) => route.applyOps(args[0], args[1]).blocks;
    });

    it('ops vacías devuelve copia exacta del original', () => {
        const original = doc(5);
        const result = applyOps(original, []);
        expect(result).toEqual(original);
        expect(result).not.toBe(original); // es una copia, no la misma referencia
    });

    it('modify reemplaza el bloque correcto sin tocar los demás', () => {
        const original = doc(5);
        const newBlock = blk('NUEVO', 'Paragraph');
        const result = applyOps(original, [{ op: 'modify', index: 2, block: newBlock }]);
        expect(result).toHaveLength(5);
        expect(result[2]).toEqual(newBlock);
        expect(result[0]).toEqual(original[0]);
        expect(result[4]).toEqual(original[4]);
    });

    it('delete elimina exactamente 1 bloque', () => {
        const original = doc(5);
        const result = applyOps(original, [{ op: 'delete', index: 2 }]);
        expect(result).toHaveLength(4);
        // El bloque eliminado ya no está
        expect(result.find(b => b.text === 'bloque-2')).toBeUndefined();
        // Los demás siguen
        expect(result.find(b => b.text === 'bloque-0')).toBeDefined();
        expect(result.find(b => b.text === 'bloque-4')).toBeDefined();
    });

    it('insert agrega 1 bloque después de la posición indicada', () => {
        const original = doc(5);
        const newBlock = blk('insertado', 'Paragraph');
        const result = applyOps(original, [{ op: 'insert', after: 3, block: newBlock }]);
        expect(result).toHaveLength(6);
        expect(result[4]).toEqual(newBlock);
    });

    it('inserta un bloque TableOfTables explícito sin convertir texto manual', async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        const original = doc(2);
        const result = route.applyOps(original, [{
            op: 'insert',
            after: 0,
            block: {
                type: 'TableOfTables',
                text: 'Lista de cuadros',
            },
        }]);
        expect(result.blocks[1]).toMatchObject({
            type: 'TableOfTables',
            text: 'Lista de cuadros',
        });
        expect(result.appliedCount).toBe(1);
    });

    it('insert with after=-1 coloca el bloque al inicio', () => {
        const original = doc(5);
        const newBlock = blk('primero', 'Heading1');
        const result = applyOps(original, [{ op: 'insert', after: -1, block: newBlock }]);
        expect(result).toHaveLength(6);
        expect(result[0]).toEqual(newBlock);
    });

    it('move no cambia el total de bloques', () => {
        const original = doc(5);
        const result = applyOps(original, [{ op: 'move', from: 0, to: 4 }]);
        expect(result).toHaveLength(5);
        expect(result[4]).toEqual(original[0]);
    });

    it('op desconocida se omite y queda reportada', async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        const original = doc(5);
        const result = route.applyOps(original, [{ op: 'explode', index: 0 }]);
        expect(result.blocks).toHaveLength(5);
        expect(result.appliedCount).toBe(0);
        expect(result.results[0]).toMatchObject({ op: 'explode', status: 'skipped' });
    });

    it('formatea resultados estructurados para devolverlos al modelo', async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        const formatted = route.formatApplyOpResults([
            {
                op: 'sort_references',
                status: 'applied',
                message: 'Referencias ordenadas alfabeticamente.',
                affectedBlocks: [3, 4, 5],
            },
            {
                op: 'patch_text',
                status: 'skipped',
                message: 'search no encontrado.',
                affectedBlocks: [],
            },
        ]);
        expect(formatted).toContain('RESULTADO ESTRUCTURADO DE OPS');
        expect(formatted).toContain('sort_references: applied bloques:[3,4,5]');
        expect(formatted).toContain('patch_text: skipped');
    });

    it('op null/undefined se ignora', () => {
        const original = doc(3);
        const result = applyOps(original, [null, undefined, { op: 'delete', index: 1 }] as any[]);
        expect(result).toHaveLength(2);
    });
});

describe('applyOps — BUG de desplazamiento de índices (sospechoso principal)', () => {
    let applyOps: (...args: any[]) => any[];

    beforeEach(async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        applyOps = (...args: any[]) => route.applyOps(args[0], args[1]).blocks;
    });

    /**
     * ESCENARIO: La IA ve el documento original [A,B,C,D,E,F] (índices 0-5)
     * y pide eliminar el bloque en índice 2 (C) y el bloque en índice 4 (E).
     * Resultado esperado: [A,B,D,F] (4 bloques)
     *
     * Con applyOps secuencial:
     * - delete 2 → [A,B,D,E,F] (C eliminado, E ahora en índice 3)
     * - delete 4 → [A,B,D,E] (F eliminado, NOT E!)
     * Resultado real: [A,B,D,E] — E no se eliminó, F sí
     * → BUG: el segundo delete borra el bloque equivocado
     */
    it('DOCUMENTA: 2 deletes consecutivos con índices del original pueden borrar bloques equivocados', () => {
        const original = [
            blk('A'), blk('B'), blk('C'), blk('D'), blk('E'), blk('F')
        ];
        // La IA intentaba eliminar C (idx 2) y E (idx 4)
        const result = applyOps(original, [
            { op: 'delete', index: 2 }, // eliminar C
            { op: 'delete', index: 4 }, // intentaba eliminar E, pero tras primer delete E está en idx 3
        ]);

        // Lo que DEBERÍA quedar: [A, B, D, F]
        const expectedTexts = ['A', 'B', 'D', 'F'];
        // Lo que REALMENTE queda con la implementación secuencial: [A, B, D, E]
        const actualTexts = result.map(b => b.text);

        // Este test documenta el comportamiento real:
        if (actualTexts.join(',') === expectedTexts.join(',')) {
            // Correcto: el bug fue corregido
            expect(result).toHaveLength(4);
            expect(result.find(b => b.text === 'C')).toBeUndefined();
            expect(result.find(b => b.text === 'E')).toBeUndefined();
        } else {
            // Bug presente: documentar el comportamiento incorrecto
            console.warn('[BUG CONFIRMADO] 2 deletes con índices originales borra bloques equivocados.');
            console.warn('Esperado: [A,B,D,F], Real:', actualTexts);
            // El test FALLA intencionalmente para señalar el bug
            expect(result.find(b => b.text === 'E')).toBeUndefined(); // E debería estar eliminado
        }
    });

    it('DOCUMENTA: delete seguido de modify puede modificar el bloque equivocado', () => {
        const original = [
            blk('A'), blk('B'), blk('C'), blk('D'), blk('E')
        ];
        const modifiedBlock = blk('D-MODIFICADO');
        // La IA veía D en índice 3. Primero elimina B (idx 1), luego modifica D (idx 3).
        // Tras eliminar B, D queda en idx 2. La instrucción "modify index 3" toca E, no D.
        const result = applyOps(original, [
            { op: 'delete', index: 1 },          // eliminar B
            { op: 'modify', index: 3, block: modifiedBlock }, // intenta modificar D (que era idx 3)
        ]);

        // Esperado: [A, C, D-MODIFICADO, E]
        // Real con secuencial: [A, C, D, E-MODIFICADO] (modify toca E en lugar de D)
        const dBlock = result.find(b => b.text === 'D' || b.text === 'D-MODIFICADO');
        if (dBlock?.text === 'D-MODIFICADO') {
            // Correcto: D fue modificado
            expect(result).toHaveLength(4);
        } else {
            console.warn('[BUG CONFIRMADO] delete + modify toca el bloque equivocado (desplazamiento de índice).');
            console.warn('D debería ser D-MODIFICADO, resultado:', result.map(b => b.text));
            // El test FALLA intencionalmente
            expect(dBlock?.text).toBe('D-MODIFICADO');
        }
    });

    it('insert + delete usan índices del original correctamente', () => {
        const original = [
            blk('A'), blk('B'), blk('C'), blk('D'), blk('E'), blk('F')
        ];
        const newBlock = blk('NUEVO', 'Paragraph');
        // La IA inserta NUEVO después de idx 1 (B), y quiere eliminar F (idx 5 en el original).
        // Con la implementación correcta (delete sobre índices originales, luego insert),
        // el resultado debe ser [A, B, NUEVO, C, D, E] — F eliminado, E conservado.
        const result = applyOps(original, [
            { op: 'insert', after: 1, block: newBlock }, // insertar después de B
            { op: 'delete', index: 5 },                  // eliminar F (índice original)
        ]);

        expect(result).toHaveLength(6); // 6 originales - 1 delete + 1 insert = 6
        expect(result.find(b => b.text === 'F')).toBeUndefined(); // F eliminado
        expect(result.find(b => b.text === 'E')).toBeDefined();   // E conservado
        expect(result.find(b => b.text === 'NUEVO')).toBeDefined(); // NUEVO insertado
    });

    it('ops_are_sequential=true no reindexa inserciones que ya dependen de ops previas', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [blk('A'), blk('B'), blk('C')];
        const result = applyOps(original, [
            { op: 'insert', after: 1, block: blk('X') },
            { op: 'insert', after: 2, block: blk('Y') },
        ], true);

        expect(result.blocks.map((block: any) => block.text)).toEqual(['A', 'B', 'X', 'Y', 'C']);
    });
});

describe('buildDocumentPromptContext — bloques numerados por índice', () => {
    it('para full edit incluye índices [0], [1], ... para todos los bloques', async () => {
        const { buildMainEditorPrompt } = await import('../src/lib/prompts');
        const blocks = doc(5);
        const context = buildMainEditorPrompt({
            hasDocument: true,
            sectionInfo: null,
            editScope: 'full',
            blocksJson: JSON.stringify(blocks),
            blocks
        } as any);
        for (let i = 0; i < 5; i++) {
            expect(context).toContain(`[${i}]`);
        }
        expect(context).toContain('bloques numerados por índice');
    });

    it('para section edit NO incluye índices (usa formato de sección)', async () => {
        const { buildMainEditorPrompt } = await import('../src/lib/prompts');
        const blocks = doc(5);
        const sectionInfo = { section: blocks.slice(3), start: 3, end: 4 };
        const context = buildMainEditorPrompt({
            hasDocument: true,
            sectionInfo,
            editScope: 'references',
            blocksJson: JSON.stringify(blocks.slice(3)),
            blocks
        } as any);
        expect(context).toContain('SECCIÓN A MODIFICAR');
        expect(context).not.toContain('[0]'); // no hay numeración de índices globales
    });
});

describe('Path legacy — riesgo cuando la IA devuelve blocks completos para un full edit', () => {
    /**
     * Este test documenta que si la IA devuelve `{"blocks":[...pocos bloques...]}`
     * en lugar de `{"ops":[...]}`, el path legacy acepta esos pocos bloques sin validación,
     * causando la pérdida de páginas.
     *
     * No podemos hacer un test de integración completo de la route aquí,
     * pero sí podemos documentar que el riesgo existe con el path `parsed.blocks`
     * cuando `sectionInfo === null`.
     */
    it('DOCUMENTA: el path legacy blocks acepta cualquier número de bloques sin validación', async () => {
        // Simular: documento original de 50 bloques
        const originalDoc = doc(50);

        // La IA devolvió solo 3 bloques (ignoró el formato ops y devolvió blocks)
        const aiReturnedBlocks = doc(3);

        // Si el código hace: finalBlocks = parsed.blocks (cuando sectionInfo === null)
        // entonces finalBlocks tendría solo 3 bloques → PÉRDIDA DE 47 BLOQUES
        const finalBlocksLegacy = aiReturnedBlocks; // esto es lo que hace el path legacy

        console.warn('[RIESGO DOCUMENTADO] Path legacy acepta', finalBlocksLegacy.length, 'bloques de', originalDoc.length, 'originales.');
        console.warn('Si la IA devuelve blocks en lugar de ops, se pierden', originalDoc.length - finalBlocksLegacy.length, 'bloques.');

        // La solución correcta sería rechazar si blocks.length < original.length * 0.85
        const threshold = originalDoc.length * 0.85;
        expect(finalBlocksLegacy.length).toBeLessThan(threshold); // confirma que el riesgo existe
    });
});

describe('Invariante de seguridad: applyOps no debe destruir el documento', () => {
    let applyOps: (...args: any[]) => any[];

    beforeEach(async () => {
        const route = await import('../src/lib/document-ops/applyOps');
        applyOps = (...args: any[]) => route.applyOps(args[0], args[1]).blocks;
    });

    it('con 1 delete sobre 50 bloques → 49 bloques', () => {
        const result = applyOps(doc(50), [{ op: 'delete', index: 10 }]);
        expect(result).toHaveLength(49);
    });

    it('con 5 deletes sobre 50 bloques → 45 bloques', () => {
        const ops = [0, 5, 10, 15, 20].map(i => ({ op: 'delete', index: i }));
        // Con desplazamiento secuencial los índices pueden estar mal, pero la longitud se reduce en 5
        const result = applyOps(doc(50), ops);
        expect(result).toHaveLength(45);
    });

    it('ops que solo modifican → nunca reduce el total de bloques', () => {
        const original = doc(20);
        const ops = [2, 5, 8, 11].map(i => ({
            op: 'modify', index: i, block: blk(`modificado-${i}`)
        }));
        const result = applyOps(original, ops);
        expect(result).toHaveLength(20);
    });

    it('ops que solo insertan → siempre aumenta el total de bloques', () => {
        const original = doc(10);
        const ops = [
            { op: 'insert', after: 2, block: blk('nuevo-1', 'Paragraph') },
            { op: 'insert', after: 9, block: blk('nuevo-2', 'Paragraph') },
        ];
        const result = applyOps(original, ops);
        expect(result).toHaveLength(12);
    });
});

describe('applyOps - busqueda tolerante con coma decimal', () => {
    it('patch_text corrige porcentajes aunque el documento tenga espacio tras la coma decimal', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const result = applyOps(
            [{ type: 'Paragraph', text: 'La cifra fue documentada en el 96, 02% de las microempresas y 13, 5% restante.' }],
            [{
                op: 'patch_text',
                search: 'documentada en el 96,02% de las microempresas y 13,5% restante',
                replace: 'documentada en el 96,02% de las microempresas y 13,5% restante',
            }],
        );

        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
        expect(result.blocks[0].text).toContain('96,02%');
        expect(result.blocks[0].text).toContain('13,5%');
    });

    it('patch_text corrige Z aunque el search no tenga el espacio decimal defectuoso', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const result = applyOps(
            [{ type: 'Paragraph', text: 'Se uso un nivel de confianza del 96 % (Z =2, 054), un margen de error.' }],
            [{
                op: 'patch_text',
                search: 'un nivel de confianza del 96 % (Z =2,054), un margen de error',
                replace: 'un nivel de confianza del 96 % (Z =2,06), un margen de error',
            }],
        );

        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
        expect(result.blocks[0].text).toContain('Z =2,06');
        expect(result.blocks[0].text).not.toContain('2, 054');
    });

    it('patch_text_all corrige todas las ocurrencias con espacio tras coma decimal', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const result = applyOps(
            [{ type: 'Paragraph', text: 'Mujeres 50, 7% y hombres 49, 3%.' }],
            [
                { op: 'patch_text_all', search: '50,7%', replace: '50,7%' },
                { op: 'patch_text_all', search: '49,3%', replace: '49,3%' },
            ],
        );

        expect(result.appliedCount).toBe(2);
        expect(result.warnings).toHaveLength(0);
        expect(result.blocks[0].text).toBe('Mujeres 50,7% y hombres 49,3%.');
    });

    it('normalize_decimal_commas corrige por estructura sin depender de search literal ni indices antiguos', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const result = applyOps(
            [
                { type: 'Paragraph', text: 'Ventas 11, 1 % y operaciones 19, 9 %.' },
                { type: 'Paragraph', text: 'Estratos 1, 2 y 3 sin decimales.' },
            ],
            [{ op: 'normalize_decimal_commas' }],
        );

        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
        expect(result.blocks[0].text).toBe('Ventas 11,1 % y operaciones 19,9 %.');
        expect(result.blocks[1].text).toBe('Estratos 1, 2 y 3 sin decimales.');
    });

    it('patch_text decimal redundante no falla si el bloque ya quedo normalizado aunque el search tenga una palabra distinta', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const result = applyOps(
            [{ type: 'Paragraph', text: 'lo que representó un crecimiento del 11,1% en valor y del 19,9% en operaciones frente a 2024.' }],
            [{
                op: 'patch_text',
                index: 0,
                search: 'un crecimiento del 11,1 % en valor y del 19,9 % en operacion',
                replace: 'un crecimiento del 11,1% en valor y del 19,9% en operacion',
            }],
        );

        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
        expect(result.blocks[0].text).toContain('11,1%');
        expect(result.blocks[0].text).toContain('19,9%');
        expect(result.blocks[0].text).toContain('operaciones');
    });
});

describe('applyOps - preserva decisiones de ubicación del modelo', () => {
    it('conserva una inserción no-Reference en la posición que eligió el modelo', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Cuerpo' },
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'insert',
            after: 3,
            block: { type: 'Heading1', text: 'Plan de mercadeo' },
        }]);

        expect(result.blocks.map(block => block.type)).toEqual([
            'Heading1',
            'Paragraph',
            'Heading1',
            'Reference',
            'Heading1',
        ]);
        expect(result.blocks[4].text).toBe('Plan de mercadeo');
        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
    });

    it('preserva el orden y la posición elegidos para varias inserciones', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Cuerpo' },
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [
            { op: 'insert', after: 3, block: { type: 'Heading1', text: 'Plan de mercadeo' } },
            { op: 'insert', after: 4, block: { type: 'Heading2', text: 'Estrategias de precio' } },
        ]);

        expect(result.blocks.map(block => block.text)).toEqual([
            'Cuerpo',
            'Contenido previo.',
            'Referencias',
            'Autor, A. (2024). Fuente. https://example.com',
            'Plan de mercadeo',
            'Estrategias de precio',
        ]);
    });

    it('conserva una referencia nueva en la posición elegida por el modelo', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'insert',
            after: 0,
            block: { type: 'Reference', text: 'Autor, B. (2025). Otra fuente. https://example.org' },
        }]);

        expect(result.blocks[1]?.text).toBe('Autor, B. (2025). Otra fuente. https://example.org');
    });

    it('conserva referencias impresas sin URL ni DOI y emite una advertencia', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'insert',
            after: 2,
            block: { type: 'Reference', text: 'Kotler, P., & Keller, K. L. (2016). Marketing management. Pearson.' },
        }]);

        expect(result.blocks).toHaveLength(4);
        expect(result.appliedCount).toBe(1);
        expect(result.warnings.join(' ')).toContain('no tiene URL o DOI verificable');
    });

    it('permite nuevas referencias con DOI', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'insert',
            after: 2,
            block: { type: 'Reference', text: 'Autor, B. (2025). Articulo. https://doi.org/10.1234/abcd.2025' },
        }]);

        expect(result.blocks.at(-1)?.text).toContain('10.1234/abcd.2025');
        expect(result.appliedCount).toBe(1);
        expect(result.warnings).toHaveLength(0);
    });

    it('preserva una inserción duplicada explícita y la advierte', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const referenceText = 'Valencia Orozco, C. H., Bedoya Bedoya, M. R., & Ocampo Parias, B. S. (2023). Conflictos en plataformas digitales: precariedad laboral y accion colectiva de los trabajadores de Rappi en Colombia. *Estudios Socio-Juridicos, 26*(1), 1-32. https://doi.org/10.12804/revistas.urosario.edu.co/sociojuridicos/a.13427';
        const original = [
            { type: 'Paragraph', text: 'Contenido previo.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: referenceText },
        ];

        const result = applyOps(original, [{
            op: 'insert',
            after: 2,
            block: { type: 'Reference', text: referenceText },
        }]);

        expect(result.blocks.filter(block => block.type === 'Reference')).toHaveLength(2);
        expect(result.appliedCount).toBe(1);
        expect(result.warnings.join(' ')).toContain('posible referencia duplicada');
    });

    it('patch_text_all sin type puede modificar referencias cuando el modelo lo solicita', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Paragraph', text: 'Cita antigua en el cuerpo.' },
            { type: 'Reference', text: 'Cita antigua. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'patch_text_all',
            search: 'Cita antigua',
            replace: 'Cita nueva',
        }]);

        expect(result.blocks[0].text).toBe('Cita nueva en el cuerpo.');
        expect(result.blocks[1].text).toBe('Cita nueva. (2024). Fuente. https://example.com');
    });

    it('patch_text_all con type Reference puede modificar referencias explicitamente', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Paragraph', text: 'Cita antigua en el cuerpo.' },
            { type: 'Reference', text: 'Cita antigua. (2024). Fuente. https://example.com' },
        ];

        const result = applyOps(original, [{
            op: 'patch_text_all',
            type: 'Reference',
            search: 'Cita antigua',
            replace: 'Cita nueva',
        }]);

        expect(result.blocks[0].text).toBe('Cita antigua en el cuerpo.');
        expect(result.blocks[1].text).toBe('Cita nueva. (2024). Fuente. https://example.com');
    });

    it('advierte pero aplica patch_text que elimina el localizador de una referencia por decisión del modelo', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Reference', text: 'Autor, A. (2024). Fuente verificable. https://example.com/fuente' },
        ];

        const result = applyOps(original, [{
            op: 'patch_text',
            index: 0,
            search: ' https://example.com/fuente',
            replace: '',
        }]);

        expect(result.blocks[0].text).toBe('Autor, A. (2024). Fuente verificable.');
        expect(result.appliedCount).toBe(1);
        expect(result.warnings.join(' ')).toContain('URL o DOI');
    });

    it('advierte pero aplica modify que quita el localizador de una referencia por decisión del modelo', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Reference', text: 'Autor, A. (2024). Fuente verificable. https://example.com/fuente' },
        ];

        const result = applyOps(original, [{
            op: 'modify',
            index: 0,
            block: { type: 'Reference', text: 'Autor, A. (2024). Fuente verificable.' },
        }]);

        expect(result.blocks[0].text).not.toContain('https://example.com/fuente');
        expect(result.appliedCount).toBe(1);
        expect(result.warnings.join(' ')).toContain('URL o DOI');
    });

    it('conserva un move de Reference antes del cuerpo cuando el modelo lo solicita', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Cuerpo' },
            { type: 'Paragraph', text: 'Contenido.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com/a' },
            { type: 'Reference', text: 'Autor, B. (2025). Fuente. https://example.com/b' },
        ];

        const result = applyOps(original, [{ op: 'move', from: 4, to: 0 }]);

        expect(result.blocks[0]?.type).toBe('Reference');
        expect(result.blocks[0]?.text).toBe('Autor, B. (2025). Fuente. https://example.com/b');
    });

    it('conserva un move no-Reference después de la bibliografía si el modelo lo solicita', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Cuerpo' },
            { type: 'Paragraph', text: 'Contenido.' },
            { type: 'Paragraph', text: 'Nota metodologica.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com/a' },
        ];

        const result = applyOps(original, [{ op: 'move', from: 1, to: 5 }]);

        expect(result.blocks.at(-1)?.type).toBe('Paragraph');
        expect(result.blocks.at(-1)?.text).toBe('Contenido.');
        expect(result.blocks[2].text).toBe('Referencias');
    });

    it('sort_references aplica literalmente el orden completo de sourceIds elegido por el modelo', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const zeta = { type: 'Reference', text: 'Zapata, A. (2024). Fuente Z.', metadata: { sourceId: 'zeta' } };
        const camara = { type: 'Reference', text: 'Cámara de Comercio. (2023). Informe.', metadata: { sourceId: 'camara' } };
        const alvarez = { type: 'Reference', text: 'Álvarez, B. (2022). Fuente A.', metadata: { sourceId: 'alvarez' } };
        const original = [
            { type: 'Heading1', text: 'Referencias' },
            zeta,
            camara,
            alvarez,
        ];

        // Deliberadamente no es un orden alfabetico: el runtime debe interpretar,
        // no reemplazar, la decision expresa del modelo.
        const result = applyOps(original, [{
            op: 'sort_references',
            sourceIds: ['camara', 'zeta', 'alvarez'],
        }]);

        expect(result.appliedCount).toBe(1);
        expect(result.results[0]).toMatchObject({ op: 'sort_references', status: 'applied' });
        expect(result.blocks.slice(1)).toEqual([camara, zeta, alvarez]);
        expect(result.blocks[1]).toBe(camara);
        expect(result.blocks[2]).toBe(zeta);
        expect(result.blocks[3]).toBe(alvarez);
    });

    it('sort_references acepta una permutacion completa de indices sin inferir otra regla', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const first = { type: 'Reference', text: '[9] Referencia Z.' };
        const middle = { type: 'Reference', text: '[2] Referencia A.' };
        const last = { type: 'Reference', text: '[7] Referencia M.' };
        const original = [
            { type: 'Heading1', text: 'Sources' },
            first,
            { type: 'Paragraph', text: 'Separador declarado por el modelo.' },
            middle,
            last,
        ];

        const result = applyOps(original, [{ op: 'sort_references', indices: [4, 1, 3] }]);

        expect(result.appliedCount).toBe(1);
        expect(result.blocks[1]).toBe(last);
        expect(result.blocks[2]).toBe(original[2]);
        expect(result.blocks[3]).toBe(first);
        expect(result.blocks[4]).toBe(middle);
    });

    it('sort_references legacy sin orden explicito falla cerrado y conserva el documento', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Reference', text: 'Z.' },
            { type: 'Reference', text: 'A.' },
        ];

        const result = applyOps(original, [{ op: 'sort_references' }]);

        expect(result.blocks).toEqual(original);
        expect(result.appliedCount).toBe(0);
        expect(result.results[0]).toMatchObject({ op: 'sort_references', status: 'failed' });
        expect(result.results[0].message).toContain('exactamente uno de sourceIds o indices');
    });

    it('sort_references rechaza ordenes parciales, duplicadas o desconocidas', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Reference', text: 'Uno.', metadata: { sourceId: 'one' } },
            { type: 'Reference', text: 'Dos.', metadata: { sourceId: 'two' } },
            { type: 'Reference', text: 'Tres.', metadata: { sourceId: 'three' } },
        ];

        for (const op of [
            { op: 'sort_references', sourceIds: ['two', 'one'] },
            { op: 'sort_references', sourceIds: ['two', 'two', 'three'] },
            { op: 'sort_references', sourceIds: ['two', 'unknown', 'one'] },
            { op: 'sort_references', indices: [2, 2, 0] },
            { op: 'sort_references', sourceIds: ['three', 'two', 'one'], indices: [2, 1, 0] },
        ]) {
            const result = applyOps(original, [op]);
            expect(result.blocks).toEqual(original);
            expect(result.appliedCount).toBe(0);
            expect(result.results[0]?.status).toBe('failed');
        }
    });

    it('move_section mueve una sección completa antes de otro heading', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Intro.' },
            { type: 'Heading1', text: 'Resultados' },
            { type: 'Paragraph', text: 'Resultados.' },
            { type: 'Heading1', text: 'Metodología' },
            { type: 'Paragraph', text: 'Método.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com/a' },
        ];

        const result = applyOps(original, [{ op: 'move_section', heading: 'Metodología', before_heading: 'Resultados' }]);

        expect(result.appliedCount).toBe(1);
        expect(result.results[0]).toMatchObject({ op: 'move_section', status: 'applied' });
        expect(result.blocks.map(block => block.text)).toEqual([
            'Introducción',
            'Intro.',
            'Metodología',
            'Método.',
            'Resultados',
            'Resultados.',
            'Referencias',
            'Autor, A. (2024). Fuente. https://example.com/a',
        ]);
    });

    it('delete_section elimina el rango definido por el nivel del heading', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Intro.' },
            { type: 'Heading1', text: 'Anexos' },
            { type: 'Heading2', text: 'Anexo A' },
            { type: 'Paragraph', text: 'Detalle.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com/a' },
        ];

        const result = applyOps(original, [{ op: 'delete_section', heading: 'Anexos' }]);

        expect(result.appliedCount).toBe(1);
        expect(result.results[0]).toMatchObject({ op: 'delete_section', status: 'applied' });
        expect(result.blocks.map(block => block.text)).toEqual([
            'Introducción',
            'Intro.',
            'Referencias',
            'Autor, A. (2024). Fuente. https://example.com/a',
        ]);
    });

    it('insert_before_section inserta cuerpo antes de Referencias aunque el destino sea la bibliografia', async () => {
        const { applyOps } = await import('../src/lib/document-ops/applyOps');
        const original = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Intro.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Reference', text: 'Autor, A. (2024). Fuente. https://example.com/a' },
        ];

        const result = applyOps(original, [{
            op: 'insert_before_section',
            heading: 'Referencias',
            blocks: [
                { type: 'Heading1', text: 'Conclusiones' },
                { type: 'Paragraph', text: 'Cierre.' },
            ],
        }]);

        expect(result.appliedCount).toBe(1);
        expect(result.results[0]).toMatchObject({ op: 'insert_before_section', status: 'applied' });
        expect(result.blocks.map(block => block.text)).toEqual([
            'Introducción',
            'Intro.',
            'Conclusiones',
            'Cierre.',
            'Referencias',
            'Autor, A. (2024). Fuente. https://example.com/a',
        ]);
    });
});
