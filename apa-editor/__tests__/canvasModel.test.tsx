import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { DocumentPages } from '../src/app/editor/DocumentPages';
import { renderDocumentBlock } from '../src/app/editor/renderDocumentBlock';

vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, layout: _layout, initial: _initial, animate: _animate, exit: _exit, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
            <div {...props}>{children}</div>
        ),
    },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderAll(blocks: any[], documentFormat: 'apa7' | 'ieee' | 'ieee830' = 'apa7') {
    return renderToStaticMarkup(
        <div>
            {blocks.map((block, index) => (
                <React.Fragment key={index}>
                    {renderDocumentBlock({ block, index, allBlocks: blocks, blockHeights: [], documentFormat })}
                </React.Fragment>
            ))}
        </div>,
    );
}

describe('Canvas — marcas inline (misma gramática que Word)', () => {
    it('renderiza subrayado, tachado, sub/superíndice, resaltado y color', () => {
        const html = renderAll([{ type: 'Paragraph', text: '<u>u</u> <s>s</s> H<sub>2</sub>O x<sup>2</sup> <mark>m</mark> <span style="color:#C00000">r</span>' }]);
        expect(html).toContain('text-decoration:underline');
        expect(html).toContain('text-decoration:line-through');
        expect(html).toContain('<sub>2</sub>');
        expect(html).toContain('<sup>2</sup>');
        expect(html).toContain('background-color:#ffff00');
        expect(html).toContain('color:#C00000');
    });

    it('renderiza [texto](url) y URLs sueltas como enlaces, sin la puntuación final', () => {
        const html = renderAll([{ type: 'Paragraph', text: 'Ver [la guía](https://apastyle.apa.org) y https://example.org/x.' }]);
        expect(html).toContain('href="https://apastyle.apa.org"');
        expect(html).toContain('href="https://example.org/x"');
        expect(html).toContain('rel="noopener noreferrer"');
    });

    it('ya no interpreta _guiones bajos_ como cursiva (Word nunca lo hizo)', () => {
        const html = renderAll([{ type: 'Paragraph', text: 'valor mi_variable_x listo' }]);
        expect(html).toContain('mi_variable_x');
        expect(html).not.toContain('<em>');
    });

    it('interpreta ***negrita cursiva***', () => {
        const html = renderAll([{ type: 'Paragraph', text: 'a ***b*** c' }]);
        expect(html).toContain('<strong><em>b</em></strong>');
    });
});

describe('Canvas — listas', () => {
    it('muestra la viñeta histórica y también numeración con niveles', () => {
        const plain = renderAll([{ type: 'ListItem', text: 'Simple' }]);
        expect(plain).toContain('•');

        const html = renderAll([
            { type: 'ListItem', text: 'Uno', metadata: { ordered: true } },
            { type: 'ListItem', text: 'Sub', metadata: { ordered: true, level: 1 } },
            { type: 'ListItem', text: 'Dos', metadata: { ordered: true } },
        ]);
        expect(html).toContain('>1.<');
        expect(html).toContain('>a.<');
        expect(html).toContain('>2.<');
        expect(html).toContain('padding-left:0.5in');
    });

    it('el formato SRS usa el mismo marcador para listas numeradas', () => {
        const html = renderAll([
            { type: 'ListItem', text: 'Uno', metadata: { ordered: true } },
            { type: 'ListItem', text: 'Dos', metadata: { ordered: true } },
        ], 'ieee830');
        expect(html).toContain('>1.<');
        expect(html).toContain('>2.<');
    });
});

describe('Canvas — tablas', () => {
    const text = ['| Grupo | Resultados |  | Total |', '| --- | --- | --- | --- |', '| A | 1 | 2 | 3 |', '|  | 4 | 5 | 9 |'].join('\n');
    const merges = [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }];

    it('aplica colSpan, rowSpan, relleno y anchos declarados', () => {
        const html = renderAll([{
            type: 'Table',
            text,
            metadata: { presentation: { table: { merges, widths: [2, 1, 1, 1], cells: [{ row: 2, col: 3, fill: 'FFF2CC', bold: true }] } } },
        }]);
        expect(html).toContain('colSpan="2"');
        expect(html).toContain('rowSpan="2"');
        expect(html).toContain('<colgroup>');
        expect(html).toMatch(/background:#FFF2CC/);
        // la celda cubierta por la combinación no se pinta: 4 + 3 + 3 celdas en vez de 16
        expect((html.match(/<(td|th)[ >]/g) ?? []).length).toBe(3 + 4 + 3);
    });

    it('sin metadata mantiene thead con una fila y el resto en tbody', () => {
        const html = renderAll([{ type: 'Table', text: text.replace('Resultados |  |', 'Resultados | R2 |') }]);
        expect(html).not.toContain('colSpan');
        expect((html.match(/<thead>[\s\S]*?<\/thead>/)?.[0].match(/<tr>/g) ?? []).length).toBe(1);
    });

    it('la tabla SRS también combina celdas', () => {
        const html = renderAll([{ type: 'Table', text, metadata: { presentation: { table: { merges } } } }], 'ieee830');
        expect(html).toContain('colSpan="2"');
        expect(html).toContain('rowSpan="2"');
    });
});

describe('Canvas — página declarada en el documento', () => {
    const noop = () => {};
    const renderPages = (blocks: any[]) => renderToStaticMarkup(
        <DocumentPages
            result={{ blocks }}
            blockHeights={[]}
            blockMeasureRefs={{ current: [] }}
            comments={[]}
            selectedCommentId={null}
            highlightedBlocks={new Set()}
            focusedReferenceWarningBlockIndex={null}
            changedBlockTexts={new Map()}
            autoResolvedIds={new Set()}
            renderBlock={() => null}
            onSelectComment={noop}
            onSolveComment={noop}
            onCompleteComment={noop}
        />,
    );
    const withLayout = (layout: Record<string, unknown>, extra: Record<string, unknown> = {}) => [
        { type: 'TitlePage', metadata: { title: 'T', documentPresentation: { layout, ...extra } } },
        { type: 'Paragraph', text: 'Cuerpo.' },
    ];

    it('sin declaración conserva la página Carta de siempre (clases fijas, sin tamaño en línea)', () => {
        const html = renderPages(withLayout({}));
        expect(html).toContain('min-h-264 w-204');
        expect(html).not.toContain('min-height:1123px');
    });

    it('A4 apaisado con márgenes propios dimensiona la página y su relleno', () => {
        const html = renderPages(withLayout({ pageSize: 'a4', orientation: 'landscape', margins: { top: 0.8, right: 0.9, bottom: 1, left: 1.1 } }));
        expect(html).toContain('width:1123px');
        expect(html).toContain('min-height:794px');
        expect(html).toContain('padding:0.8in 0.9in 1in 1.1in');
        expect(html).not.toContain('min-h-264 w-204');
        expect(html).toContain('A4');
    });

    it('la clave histórica marginInches sigue funcionando', () => {
        const html = renderPages(withLayout({ marginInches: 0.75 }));
        expect(html).toContain('padding:0.75in 0.75in 0.75in 0.75in');
    });

    it('muestra el pie de página solo si el documento lo declara', () => {
        expect(renderPages(withLayout({}))).not.toContain('Confidencial');
        expect(renderPages(withLayout({}, { footer: { text: 'Confidencial' } }))).toContain('Confidencial');
    });
});
