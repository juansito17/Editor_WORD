import { describe, expect, it } from 'vitest';
import { buildChatImageNote } from '../src/lib/chat-edit/requestContextUtils';

describe('buildChatImageNote', () => {
    it('does not prescribe a visible caption, title, or note for an attached image', () => {
        const instruction = buildChatImageNote([{ name: 'figure.png' }], 'ieee');

        expect(instruction).toContain('metadata.presentation.caption');
        expect(instruction).toContain('metadata.presentation.note');
        expect(instruction).not.toContain('"title":"Titulo"');
        expect(instruction).not.toContain('"note":"Nota."');
        expect(instruction).not.toContain('"note":"Note."');
    });
});
