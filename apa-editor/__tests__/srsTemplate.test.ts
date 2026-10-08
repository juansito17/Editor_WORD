import { describe, expect, it } from 'vitest';
import {
    SRS_BIBLIOGRAPHY_SECTION_ID,
    SRS_REQUIRED_SECTION_IDS,
    SRS_SECTIONS,
    buildSrsSkeleton,
    extractSrsPlaceholders,
    hasSrsPlaceholder,
    splitSrsPlaceholders,
    stripSrsPlaceholdersForExport,
    insertMissingSrsSections,
} from '../src/lib/srsTemplate';
import { computeHeadingNumbers } from '../src/lib/srsNumbering';
import { parsePipeTableRows } from '../src/lib/pipeTable';
import { resolveDocumentPresentation } from '../src/lib/modelPresentation';

describe('buildSrsSkeleton', () => {
    const blocks = buildSrsSkeleton({ projectName: 'Plataforma de gestión', revision: '0.1', author: 'Ana Pérez', date: '2026-10-02' });

    it('starts with the cover, the document control, the signatures and the table of contents', () => {
        const types = blocks.slice(0, 8).map(block => block.type);
        expect(types).toEqual(['TitlePage', 'Heading1', 'Table', 'Paragraph', 'Table', 'PageBreak', 'TableOfContents', 'Heading1']);
        expect(blocks[0].metadata).toMatchObject({
            title: 'Especificación de requisitos de software',
            project: 'Plataforma de gestión',
            revision: '0.1',
            srsSection: 'cover',
        });
    });

    it('declares the labels, header and footer as model data (the renderer never invents them)', () => {
        const presentation = resolveDocumentPresentation(blocks);
        expect(presentation.locale).toBe('es');
        expect(presentation.labels).toMatchObject({ note: 'Nota.', appendix: 'Anexo', tableOfContents: 'Contenido' });
        // captions are declared per block, so no table/figure label or automatic numbering is set document-wide
        expect(presentation.labels).not.toHaveProperty('table');
        expect(presentation.numbering).toEqual({});
        const documentPresentation = (blocks[0].metadata as any).documentPresentation;
        expect(documentPresentation.header).toEqual({
            title: 'Especificación de requisitos de software',
            revisionLabel: 'Rev.',
            pageLabel: 'Pág.',
        });
        expect(documentPresentation.footer).toEqual({ text: 'Descripción de requisitos del software' });
    });

    it('contains every section of the template in order, numbered like the template', () => {
        const headings = blocks.filter(block => /^Heading[1-3]$/.test(block.type) && (block.metadata as any)?.srsSection);
        const ids = headings.map(block => (block.metadata as any).srsSection);
        for (const required of SRS_REQUIRED_SECTION_IDS) expect(ids).toContain(required);
        const orderedRequired = ids.filter(id => SRS_REQUIRED_SECTION_IDS.includes(id));
        expect(orderedRequired).toEqual([...SRS_REQUIRED_SECTION_IDS]);

        const numbers = computeHeadingNumbers(blocks);
        const numberOf = (id: string) => {
            const index = blocks.findIndex(block => (block.metadata as any)?.srsSection === id);
            return numbers.get(index);
        };
        expect(numberOf('introduction')).toBe('1');
        expect(numberOf('references')).toBe('1.5');
        expect(numberOf('general-description')).toBe('2');
        expect(numberOf('specific-requirements')).toBe('3');
        expect(numberOf('user-interfaces')).toBe('3.1.1');
        expect(numberOf('functional-requirement')).toBe('3.2.1');
        expect(numberOf('portability')).toBe('3.3.6');
        expect(numberOf('other-requirements')).toBe('3.4');
        expect(numberOf('project-design')).toBe('4');
        expect(numberOf('gui-design')).toBe('4.3');
        expect(numberOf('appendices')).toBe('5');
    });

    it('puts the unnumbered APA reference section before the appendices', () => {
        const bibliography = blocks.findIndex(block => (block.metadata as any)?.srsSection === SRS_BIBLIOGRAPHY_SECTION_ID);
        const appendices = blocks.findIndex(block => (block.metadata as any)?.srsSection === 'appendices');
        const design = blocks.findIndex(block => (block.metadata as any)?.srsSection === 'gui-design');
        expect(bibliography).toBeGreaterThan(design);
        expect(bibliography).toBeLessThan(appendices);
        expect(blocks[bibliography]).toMatchObject({ type: 'ReferenceHeading' });
        expect((blocks[bibliography].metadata as any).presentation.numbered).toBe(false);
    });

    it('builds parseable tables, including blank cells for the forms', () => {
        const byId = (id: string) => blocks.find(block => (block.metadata as any)?.srsSection === id)!;
        const control = parsePipeTableRows(byId('document-control-table').text)!;
        expect(control[0]).toEqual(['Fecha', 'Revisión', 'Autor', 'Verificado dep. Calidad.']);
        expect(control[1]).toEqual(['2026-10-02', '0.1', 'Ana Pérez', '']);

        const signatures = parsePipeTableRows(byId('validation-table').text)!;
        expect(signatures).toHaveLength(3);
        expect(signatures[1]).toEqual(['', '']);

        const requirement = parsePipeTableRows(byId('requirement-table').text)!;
        expect(requirement.map(row => row[0])).toEqual([
            'Número de requisito', 'Nombre de requisito', 'Tipo', 'Fuente del requisito', 'Prioridad del requisito',
        ]);
        expect(requirement[2][1]).toContain('☐ Requisito');
        expect((byId('requirement-table').metadata as any).srsRequirement).toEqual({ id: 'RF-01' });

        const references = parsePipeTableRows(byId('references-table').text)!;
        expect(references[0]).toEqual(['Referencia', 'Título', 'Ruta', 'Fecha', 'Autor']);
        expect(references[1]).toEqual(['', '', '', '', '']);
    });

    it('leaves values the caller did not provide empty instead of inventing them', () => {
        const empty = buildSrsSkeleton();
        expect(empty[0].metadata).toMatchObject({ project: '', revision: '' });
        expect(empty[0].metadata).not.toHaveProperty('author');
        const control = parsePipeTableRows(empty[2].text)!;
        expect(control[1]).toEqual(['', '', '', '']);
    });

    it('never types the heading numbers into the text', () => {
        for (const block of blocks.filter(candidate => /^Heading\d$/.test(candidate.type))) {
            expect(block.text).not.toMatch(/^\d+(\.\d+)*[.)]?\s/);
        }
    });

    it('marks every unfinished section with a detectable placeholder', () => {
        const withPlaceholders = blocks.filter(block => hasSrsPlaceholder(block.text));
        const hinted = SRS_SECTIONS.filter(section => section.hint).length;
        expect(withPlaceholders.length).toBeGreaterThanOrEqual(hinted);
        expect(hasSrsPlaceholder('[Completar]')).toBe(true);
        expect(hasSrsPlaceholder('texto final sin marcadores')).toBe(false);
    });
});

describe('insertMissingSrsSections', () => {
    const idsOf = (blocks: any[]) => blocks.map(block => block.metadata?.srsSection).filter(Boolean);

    it('places the complete template before the content of a document without SRS structure', () => {
        const existing = [{ type: 'Paragraph', text: 'Contenido previo del usuario.' }];
        const result = insertMissingSrsSections(existing, { projectName: 'Demo' });
        expect(result.wholeTemplate).toBe(true);
        expect(result.blocks[0].type).toBe('TitlePage');
        expect(result.blocks[result.blocks.length - 1]).toBe(existing[0]);
        expect(result.blocks).toHaveLength(buildSrsSkeleton().length + 1);
    });

    it('adds only the missing sections, at their template position, without touching existing blocks', () => {
        const skeleton = buildSrsSkeleton({ projectName: 'Demo', revision: '1' });
        const withoutScope = skeleton.filter(block => !['scope', 'scope-body'].includes((block.metadata as any)?.srsSection));
        const edited = withoutScope.map(block => block.type === 'Paragraph' ? { ...block, text: 'Redactado.' } : block);

        const result = insertMissingSrsSections(edited);
        expect(result.wholeTemplate).toBe(false);
        expect(result.insertedIds).toEqual(['scope']);

        const ids = idsOf(result.blocks);
        expect(ids.indexOf('scope')).toBe(ids.indexOf('purpose-body') + 1);
        expect(ids.indexOf('scope')).toBeLessThan(ids.indexOf('personnel'));
        // the existing, already edited paragraphs are the same objects
        for (const block of edited) expect(result.blocks).toContain(block);
    });

    it('restores a missing front matter (cover first) and a missing contents block', () => {
        const skeleton = buildSrsSkeleton({ projectName: 'Demo' });
        const withoutFront = skeleton.filter(block => !['cover', 'table-of-contents'].includes((block.metadata as any)?.srsSection));
        const result = insertMissingSrsSections(withoutFront);
        expect(result.insertedIds).toEqual(['cover', 'table-of-contents']);
        expect(result.blocks[0].type).toBe('TitlePage');
        const ids = idsOf(result.blocks);
        expect(ids.indexOf('table-of-contents')).toBeGreaterThan(ids.indexOf('validation-table'));
        expect(ids.indexOf('table-of-contents')).toBeLessThan(ids.indexOf('introduction'));
    });

    it('is a no-op for a complete SRS', () => {
        const complete = buildSrsSkeleton();
        const result = insertMissingSrsSections(complete);
        expect(result.insertedIds).toEqual([]);
        expect(result.blocks).toEqual(complete);
    });
});

describe('splitSrsPlaceholders', () => {
    it('separates prose from [Completar] markers and keeps their hints', () => {
        expect(splitSrsPlaceholders('Sigue pendiente. [Completar: modalidad de salida] La traducción continúa.')).toEqual([
            { text: 'Sigue pendiente. ' },
            { placeholder: 'modalidad de salida' },
            { text: ' La traducción continúa.' },
        ]);
        expect(extractSrsPlaceholders('| Nombre | [Completar] |')).toEqual(['']);
        expect(extractSrsPlaceholders('Texto sin marcadores')).toEqual([]);
    });
});

describe('stripSrsPlaceholdersForExport', () => {
    it('removes markers, drops marker-only blocks and remaps comments', () => {
        const blocks = [
            { type: 'Heading2', text: 'Alcance' },
            { type: 'Paragraph', text: '[Completar: audiencia.]' },
            { type: 'Paragraph', text: 'Sigue pendiente. [Completar: modalidad] La traducción continúa.' },
            { type: 'Table', text: ['| Nombre | [Completar] |', '| --- | --- |'].join('\n') },
        ];
        const comments = [{ text: 'a', blockIndices: [1], selection: '' }, { text: 'b', blockIndices: [2, 3], selection: '' }];
        const result = stripSrsPlaceholdersForExport(blocks, comments);
        expect(result.blocks.map(block => block.text)).toEqual([
            'Alcance',
            'Sigue pendiente. La traducción continúa.',
            ['| Nombre | |', '| --- | --- |'].join('\n'),
        ]);
        expect(result.comments).toEqual([{ text: 'b', blockIndices: [1, 2], selection: '' }]);
        expect(blocks[1].text).toBe('[Completar: audiencia.]');
    });
});
