import { describe, expect, it } from 'vitest';
import { buildResumeSummary } from '@/lib/chat-edit/resumeSummary';
import { EDIT_TOOL_NAMES } from '@/lib/chat-edit/agentLoop';
import { toHistoryEntry } from '@/app/editor/chatSidebarShared';

describe('buildResumeSummary', () => {
    it('lists applied edits with their text and counts the rest', () => {
        const summary = buildResumeSummary([
            { call: { name: 'read_blocks', args: { from: 0, to: 10 } }, failed: false },
            { call: { name: 'read_blocks', args: { from: 11, to: 20 } }, failed: false },
            {
                call: {
                    name: 'edit_document',
                    args: { ops: [
                        { op: 'insert', after: 4, block: { type: 'heading2', text: 'Marco teórico' } },
                        { op: 'patch_text', index: 7, search: 'Senacol', replace: 'SeñaCol' },
                    ] },
                },
                failed: false,
            },
            { call: { name: 'edit_document', args: { ops: [{ op: 'delete', index: 2 }] } }, failed: true },
        ], EDIT_TOOL_NAMES);

        expect(summary).toContain('no los repitas');
        expect(summary).toContain('insert · tras bloque 4 · heading2 "Marco teórico"');
        expect(summary).toContain('patch_text · bloque 7 · "Senacol" → "SeñaCol"');
        expect(summary).not.toContain('bloque 2');
        expect(summary).toContain('Leer bloques ×2');
        expect(summary).toContain('1 acción(es) fallaron');
    });

    it('says when nothing was changed', () => {
        expect(buildResumeSummary([], EDIT_TOOL_NAMES)).toContain('No se llegó a aplicar ningún cambio');
    });
});

describe('toHistoryEntry', () => {
    it('adds the progress of an interrupted answer to its history content', () => {
        const entry = toHistoryEntry({ role: 'assistant', content: 'Apliqué los cambios.', resume: { summary: 'Cambios ya aplicados: X' } });
        expect(entry.content).toBe('Apliqué los cambios.\n\n[Progreso de esta respuesta interrumpida]\nCambios ya aplicados: X');
        expect(toHistoryEntry({ role: 'user', content: 'hola' }).content).toBe('hola');
    });
});
