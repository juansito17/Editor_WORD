import { describe, expect, it } from 'vitest';

import { reconcileInTextCitationToolCalls } from '../src/lib/chat-edit/legacyToolPlanningRules';

describe('reconcileInTextCitationToolCalls', () => {
    it('keeps an audit finding advisory until the model selects a correction', () => {
        const result = reconcileInTextCitationToolCalls({
            calls: [],
            inTextCitationValidationRequested: true,
            referenceCorrectionRequested: false,
            referenceCorrectionDone: false,
            correctInTextCitationRequested: false,
            auditInTextCitationRequested: true,
            availableToolNames: new Set(['audit_in_text_citations', 'correct_in_text_citations']),
            executedToolNames: ['audit_in_text_citations'],
        });

        expect(result.calls).toEqual([]);
        expect(result.correctInTextCitationRequested).toBe(false);
    });

    it('keeps the correction tool available when the model explicitly selected it', () => {
        const result = reconcileInTextCitationToolCalls({
            calls: [],
            inTextCitationValidationRequested: true,
            referenceCorrectionRequested: false,
            referenceCorrectionDone: false,
            correctInTextCitationRequested: true,
            auditInTextCitationRequested: false,
            availableToolNames: new Set(['correct_in_text_citations']),
            executedToolNames: [],
        });

        expect(result.calls).toEqual([{ name: 'correct_in_text_citations', args: {} }]);
    });
});
