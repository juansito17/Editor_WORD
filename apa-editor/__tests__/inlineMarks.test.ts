import { describe, expect, it } from 'vitest';
import { parseInlineMarks, stripInlineMarks } from '@/lib/inlineMarks';

describe('parseInlineMarks', () => {
    it('devuelve un único segmento sin marcas para texto plano', () => {
        expect(parseInlineMarks('texto simple')).toEqual([{ text: 'texto simple' }]);
        expect(parseInlineMarks('')).toEqual([]);
    });

    it('mantiene la gramática histórica de Word: **negrita**, *cursiva* y ^superíndice^', () => {
        expect(parseInlineMarks('a **b** c *d* e^2^')).toEqual([
            { text: 'a ' },
            { text: 'b', bold: true },
            { text: ' c ' },
            { text: 'd', italic: true },
            { text: ' e' },
            { text: '2', superscript: true },
        ]);
    });

    it('interpreta ***negrita cursiva*** como ambas marcas (antes Word dejaba asteriscos sueltos)', () => {
        expect(parseInlineMarks('***Ojo***')).toEqual([{ text: 'Ojo', bold: true, italic: true }]);
    });

    it('soporta subrayado, tachado, subíndice, superíndice y resaltado con etiquetas', () => {
        expect(parseInlineMarks('H<sub>2</sub>O <u>u</u> <s>s</s> <mark>m</mark> x<sup>2</sup>')).toEqual([
            { text: 'H' },
            { text: '2', subscript: true },
            { text: 'O ' },
            { text: 'u', underline: true },
            { text: ' ' },
            { text: 's', strike: true },
            { text: ' ' },
            { text: 'm', highlight: true },
            { text: ' x' },
            { text: '2', superscript: true },
        ]);
    });

    it('lee color y fondo desde <span style> con hex de 3 o 6 dígitos y descarta lo demás', () => {
        expect(parseInlineMarks('<span style="color:#1f4e79;background-color:#fc0">x</span>')).toEqual([
            { text: 'x', color: '1F4E79', highlight: 'FFCC00' },
        ]);
        // sin color válido el span no es una marca y queda literal
        expect(stripInlineMarks('<span style="font-size:20px">x</span>')).toBe('<span style="font-size:20px">x</span>');
    });

    it('anida marcas: <u>**x**</u> y enlaces con formato', () => {
        expect(parseInlineMarks('<u>**x**</u>')).toEqual([{ text: 'x', underline: true, bold: true }]);
        expect(parseInlineMarks('[**guía** APA](https://apastyle.apa.org)')).toEqual([
            { text: 'guía', href: 'https://apastyle.apa.org', bold: true },
            { text: ' APA', href: 'https://apastyle.apa.org' },
        ]);
    });

    it('convierte URLs sueltas en enlaces sin arrastrar la puntuación final', () => {
        expect(parseInlineMarks('Ver https://doi.org/10.1000/xyz123.')).toEqual([
            { text: 'Ver ' },
            { text: 'https://doi.org/10.1000/xyz123', href: 'https://doi.org/10.1000/xyz123' },
            { text: '.' },
        ]);
    });

    it('no trata guiones bajos como cursiva (snake_case y DOIs quedan intactos)', () => {
        expect(parseInlineMarks('mi_variable_x y 10.1000/a_b_c')).toEqual([{ text: 'mi_variable_x y 10.1000/a_b_c' }]);
    });

    it('deja literales las marcas incompletas y los símbolos de comparación', () => {
        expect(stripInlineMarks('p < 0.05 y q > 3, <u>sin cierre')).toBe('p < 0.05 y q > 3, <u>sin cierre');
        expect(stripInlineMarks('**sin cierre')).toBe('**sin cierre');
    });

    it('stripInlineMarks devuelve lo que ve el lector', () => {
        expect(stripInlineMarks('**A** <u>B</u> [C](https://x.org) *D*')).toBe('A B C D');
    });
});
