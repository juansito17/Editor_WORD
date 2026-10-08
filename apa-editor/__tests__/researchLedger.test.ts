import { describe, expect, it } from 'vitest';
import { createResearchLedger, RESEARCH_WITHOUT_EDIT_NUDGE } from '../src/lib/chat-edit/researchLedger';

describe('researchLedger', () => {
    it('groups variants of the same dataset search and marks the topic exhausted', () => {
        const ledger = createResearchLedger();
        ledger.recordNativeAction({ type: 'search', query: '"LSC-54" "112145"' });
        ledger.recordNativeAction({ type: 'search', query: '"LSC-54: A landmark-based dataset" site:pubmed.ncbi.nlm.nih.gov' });
        ledger.recordNativeAction({ type: 'search', query: '"LSC-54"' });
        ledger.recordNativeAction({ type: 'search', query: '"Neural Sign Language Translation" Camgoz 2018' });
        const memo = ledger.takeMemo();
        expect(memo).toContain('TEMAS AGOTADOS: ""LSC-54" "112145""');
        expect(memo).toContain('(3 búsquedas)');
        expect(memo).toContain('Neural Sign Language Translation');
        expect(memo).not.toMatch(/AGOTADOS:.*Camgoz/);
    });

    it('remembers read parts of a source and says which remain', () => {
        const ledger = createResearchLedger();
        ledger.recordSearch('sign language dataset');
        ledger.recordToolCall('web_fetch', { url: 'https://arxiv.org/pdf/1706.03762' }, 'CONTENIDO DE x (parte 1 de 6, páginas 1–3):', false);
        ledger.recordToolCall('web_fetch', { url: 'https://arxiv.org/pdf/1706.03762', part: 2 }, 'CONTENIDO DE x (parte 2 de 6):', false);
        expect(ledger.takeMemo()).toContain('https://arxiv.org/pdf/1706.03762 (partes 1, 2 de 6');
    });

    it('stays quiet when nothing new happened or there is too little', () => {
        const ledger = createResearchLedger();
        ledger.recordSearch('una sola búsqueda');
        expect(ledger.takeMemo()).toBe('');
        ledger.recordSearch('otra cosa distinta');
        ledger.recordSearch('tercer tema aparte');
        expect(ledger.takeMemo()).not.toBe('');
        expect(ledger.takeMemo()).toBe('');
    });

    it('asks to apply findings after much research without edits, and resets on edit', () => {
        const ledger = createResearchLedger();
        for (let i = 0; i < RESEARCH_WITHOUT_EDIT_NUDGE; i++) ledger.recordSearch(`tema ${['alfa', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota'][i]} distinto`);
        expect(ledger.takeMemo()).toContain('aplica ya con edit_document');
        ledger.recordToolCall('edit_document', {}, 'ok', false);
        expect(ledger.takeMemo()).not.toContain('aplica ya');
    });
});

describe('researchLedger: unreadable URLs', () => {
    it('lists URLs that failed so the model does not retry them', () => {
        const ledger = createResearchLedger();
        ledger.recordSearch('uno');
        ledger.recordSearch('dos distinto');
        ledger.recordToolCall('web_fetch', { url: 'https://onlinelibrary.wiley.com/doi/full/10.1049/x' }, 'Error: no se pudo leer', true);
        expect(ledger.takeMemo()).toContain('no las reintentes): https://onlinelibrary.wiley.com/doi/full/10.1049/x');
    });
});
