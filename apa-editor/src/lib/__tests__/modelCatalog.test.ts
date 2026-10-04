import { describe, expect, it } from 'vitest';
import {
    CODEX_MODEL_OPTIONS,
    DEFAULT_CODEX_MODEL_ID,
    DEEPSEEK_MODEL_OPTIONS,
    GEMINI_REST_MODEL_OPTIONS,
    normalizeDeepSeekModelId,
    normalizeGeminiRestFallbackModels,
    normalizeGeminiRestModelId,
    normalizeZaiModelId,
    ZAI_MODEL_OPTIONS,
} from '../llm/modelCatalog';
import { DEFAULT_CLAUDE_CODE_MODEL, normalizeClaudeCodeModel } from '../claudeCodeModels';
import { normalizeGitHubCopilotModel } from '../githubCopilotModels';

describe('catálogo vigente de modelos', () => {
    it('usa modelos Gemini actuales y migra aliases retirados', () => {
        expect(GEMINI_REST_MODEL_OPTIONS).toContain('gemini-3.7-flash');
        expect(GEMINI_REST_MODEL_OPTIONS).toContain('gemini-3.8-flash');
        expect(GEMINI_REST_MODEL_OPTIONS).not.toContain('gemini-2.0-flash');
        expect(normalizeGeminiRestModelId('gemini-2.0-flash')).toBe('gemini-3.6-flash');
        expect(GEMINI_REST_MODEL_OPTIONS).toContain('gemini-3.6-flash');
        expect(GEMINI_REST_MODEL_OPTIONS).not.toContain('gemini-3.5-pro');
        expect(normalizeGeminiRestModelId('gemini-3.5-pro')).toBe('gemini-3.1-pro-preview');
        expect(normalizeGeminiRestModelId('gemma-4-31b-it')).toBe('gemma-4-31b-it');
    });

    it('normaliza fallbacks Gemini sin duplicados', () => {
        expect(normalizeGeminiRestFallbackModels(['gemini-3.5-pro', 'gemini-3.1-pro', 'gemini-3.5-pro'])).toEqual([
            'gemini-3.1-pro-preview',
        ]);
    });

    it('expone DeepSeek V4 y migra aliases legacy', () => {
        expect(DEEPSEEK_MODEL_OPTIONS).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
        expect(normalizeDeepSeekModelId('deepseek-chat')).toBe('deepseek-flash');
        expect(normalizeDeepSeekModelId('deepseek-reasoner')).toBe('deepseek-flash');
    });

    it('conserva defaults actuales por proveedor', () => {
        expect(DEFAULT_CODEX_MODEL_ID).toBe('gpt-6.1-sol');
        expect(CODEX_MODEL_OPTIONS).toContain('gpt-6-astra');
        expect(ZAI_MODEL_OPTIONS).toContain('glm-5.3');
        expect(normalizeZaiModelId('glm-4.7-flashx')).toBe('glm-4.7-flashx');
        expect(DEFAULT_CLAUDE_CODE_MODEL).toBe('claude-sonnet-5');
        expect(normalizeClaudeCodeModel('claude-sonnet-4-6')).toBe('claude-sonnet-5');
        expect(normalizeGitHubCopilotModel('gpt-5.1-codex')).toBe('gpt-5.3-codex');
    });
});
