import { describe, expect, it } from 'vitest';

import { resolveChatModeTaskState } from '@/app/api/chat-edit/route';

describe('chat mode routing', () => {
    it('forces plan mode into review-only document_review', () => {
        const state = resolveChatModeTaskState({
            chatMode: 'plan',
            classifiedTaskType: 'simple_edit',
            intentMessageBase: 'Reescribe la introduccion',
        });

        expect(state.requestedChatMode).toBe('plan');
        expect(state.taskType).toBe('document_review');
        expect(state.reviewOnly).toBe(true);
        expect(state.intentMessage).toContain('Modo Plan activo');
        expect(state.intentMessage).toContain('No modifiques el documento');
    });

    it('keeps edit mode as the classified task and allows edits', () => {
        const state = resolveChatModeTaskState({
            chatMode: 'edit',
            classifiedTaskType: 'simple_edit',
            intentMessageBase: 'Reescribe la introduccion',
        });

        expect(state.requestedChatMode).toBe('edit');
        expect(state.taskType).toBe('simple_edit');
        expect(state.reviewOnly).toBe(false);
        expect(state.intentMessage).toBe('Reescribe la introduccion');
    });

    it('defaults unknown modes to edit behavior', () => {
        const state = resolveChatModeTaskState({
            chatMode: 'act',
            classifiedTaskType: 'simple_edit',
            intentMessageBase: 'Agrega una conclusion',
        });

        expect(state.requestedChatMode).toBe('edit');
        expect(state.taskType).toBe('simple_edit');
        expect(state.reviewOnly).toBe(false);
    });
});
