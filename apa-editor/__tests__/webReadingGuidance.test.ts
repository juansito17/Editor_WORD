import { describe, expect, it } from 'vitest';
import { webReadingGuidance } from '../src/lib/chat-edit/singleLoopRuntime';

describe('webReadingGuidance', () => {
    it('routes known URLs to web_fetch when Codex search is cached', () => {
        const text = webReadingGuidance({ codexNativeWebSearchEnabled: true, codexNativeWebSearchMode: 'cached' }, 'openai-codex');
        expect(text).toContain('NO abre páginas en vivo');
        expect(text).toContain('web_fetch');
    });

    it('still prefers web_fetch for reading in live mode', () => {
        const text = webReadingGuidance({ codexNativeWebSearchEnabled: true, codexNativeWebSearchMode: 'live' }, 'openai-codex');
        expect(text).not.toContain('NO abre páginas en vivo');
        expect(text).toContain('web_fetch');
    });

    it('adds nothing without Codex native search', () => {
        expect(webReadingGuidance({ codexNativeWebSearchEnabled: false }, 'openai-codex')).toBe('');
        expect(webReadingGuidance({ codexNativeWebSearchEnabled: true }, 'gemini-api')).toBe('');
    });
});
