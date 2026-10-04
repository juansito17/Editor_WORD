import { describe, expect, it } from 'vitest';
import { describeDocxExportFailure } from '../src/lib/docxExportError';

const error = (message: string) => ({ code: 'X', severity: 'error', message, fixable: false });
const warning = (message: string) => ({ code: 'X', severity: 'warning', message, fixable: false });

describe('describeDocxExportFailure', () => {
    it('lists the blocking validation errors of a 422 and ignores warnings', () => {
        const message = describeDocxExportFailure(422, {
            error: 'Document has invalid structured formatting data',
            issues: [warning('solo advertencia'), error('La cita declarada 1 requiere text y al menos un sourceId.')],
        });

        expect(message).toContain('1 error de formato');
        expect(message).toContain('- La cita declarada 1 requiere text y al menos un sourceId.');
        expect(message).not.toContain('solo advertencia');
    });

    it('caps the listed errors and reports how many were left out', () => {
        const issues = Array.from({ length: 8 }, (_, index) => error(`error ${index + 1}`));
        const message = describeDocxExportFailure(422, { issues });

        expect(message).toContain('8 errores de formato');
        expect(message).toContain('- error 5');
        expect(message).not.toContain('- error 6');
        expect(message).toContain('… y 3 más.');
    });

    it('surfaces the server error of non-validation failures', () => {
        expect(describeDocxExportFailure(500, { error: 'Error generating DOCX: boom' }))
            .toBe('Error al generar el archivo DOCX. Error generating DOCX: boom');
        expect(describeDocxExportFailure(413, { error: 'Document request too large' }))
            .toContain('Document request too large');
    });

    it('falls back to the generic message when the body is not usable', () => {
        expect(describeDocxExportFailure(500, null)).toBe('Error al generar el archivo DOCX.');
        expect(describeDocxExportFailure(422, { issues: [warning('x')] })).toBe('Error al generar el archivo DOCX.');
    });
});
