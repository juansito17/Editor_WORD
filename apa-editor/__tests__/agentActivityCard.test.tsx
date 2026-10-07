import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentActivityCard, detailLines, stripTiming } from '../src/app/editor/AgentActivityCard';
import type { ChatMessage, ReasoningStep } from '../src/app/editor/chatSidebarShared';

const search = (stepIndex: number, query: string): ReasoningStep => ({
    phase: 'execute', stepIndex, label: 'Búsqueda web', detail: `"${query}"`, toolName: 'web_search', status: 'completed', outcome: 'ok',
});

function render(msg: ChatMessage) {
    return renderToStaticMarkup(<AgentActivityCard index={0} msg={msg} toggledCards={new Set()} setToggledCards={() => {}} />);
}

describe('AgentActivityCard', () => {
    it('drops a bare duration from the merged description', () => {
        expect(stripTiming('3 ms')).toBe('');
        expect(stripTiming('Requisito de seguridad · 1.2 s')).toBe('Requisito de seguridad');
        expect(stripTiming('redactando · 57 ops')).toBe('redactando · 57 ops');
    });

    it('names the step in progress in the headline', () => {
        const html = render({
            role: 'assistant',
            content: '__thinking__',
            reasoningSteps: [
                search(1, 'IEEE 830'),
                { phase: 'execute', stepIndex: 2, label: 'Editar documento', detail: 'redactando · 23 ops', toolName: 'edit_document', status: 'running' },
            ],
        });
        expect(html).toContain('Trabajando · Editar documento');
        expect(html).toContain('redactando · 23 ops');
    });

    it('merges the same page opened twice and tells searches from pages', () => {
        const page = (stepIndex: number): ReasoningStep => ({ ...search(stepIndex, ''), detail: 'Abrir cidob.org', searchAction: 'open_page' });
        const lines = detailLines([search(1, 'IEEE 830'), page(2), page(3)]);
        expect(lines.map(line => [line.text, line.count, line.icon])).toEqual([
            ['"IEEE 830"', 1, 'search'],
            ['Abrir cidob.org', 2, 'page'],
        ]);
    });

    it('lets grouped web searches unfold', () => {
        const html = render({
            role: 'assistant',
            content: '__thinking__',
            reasoningSteps: [search(1, 'IEEE 830'), search(2, 'requisitos no funcionales'), { phase: 'execute', stepIndex: 3, label: 'Leer bloques', detail: '[0–29]', toolName: 'read_blocks', status: 'running' }],
            sources: [{ title: 'IEEE', uri: 'https://ieee.org/830' }],
        });
        expect(html).toMatch(/aria-expanded="false"[^>]*>.*Búsqueda web.*×2/);
    });
});
