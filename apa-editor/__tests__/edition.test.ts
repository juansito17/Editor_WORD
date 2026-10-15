import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEdition, isProviderAvailable } from '../src/lib/edition';
import { createProvider } from '../src/lib/llm/factory';
import { discoverModelCatalog } from '../src/lib/llm/catalogDiscovery';
import { PROVIDER_IDS } from '../src/lib/llm/registry';
import { GeminiCliClient } from '../src/lib/gemini-cli';
import { resolveCopilotApiToken } from '../src/lib/githubCopilot';
import { runClaudeQuery } from '../src/lib/claude-code';
import { normalizeSearchEngine } from '../src/lib/media/searchEngine';
import { performWebSearch } from '../src/lib/searchService';

describe('editions', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('is the personal edition unless told otherwise', () => {
        expect(getEdition()).toBe('personal');
        expect(PROVIDER_IDS.every(isProviderAvailable)).toBe(true);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'Commercial');
        expect(getEdition()).toBe('commercial');
    });

    it('commercial: only official API providers', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect(PROVIDER_IDS.filter(isProviderAvailable)).toEqual(['gemini-api', 'zai', 'deepseek', 'openai-api', 'anthropic-api']);
        for (const id of ['gemini-cli', 'github-copilot', 'claude-code', 'openai-codex', 'ollama']) {
            expect(isProviderAvailable(id)).toBe(false);
            expect(() => createProvider(id, {})).toThrow('no está disponible en esta edición');
            expect(() => createProvider({ type: id })).toThrow('no está disponible en esta edición');
        }
        expect(() => createProvider('deepseek', { apiKey: 'k' })).not.toThrow();
    });

    it('commercial: no model catalog for the excluded providers', async () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        await expect(discoverModelCatalog('ollama', {})).rejects.toThrow('no está disponible en esta edición');
    });

    it('commercial: subscription clients refuse to start even outside the provider registry', async () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect(() => new GeminiCliClient({})).toThrow('Gemini CLI no está disponible');
        await expect(resolveCopilotApiToken({ githubToken: 'ghp_x' })).rejects.toThrow('GitHub Copilot no está disponible');
        const claude = runClaudeQuery({ config: {} as never, message: {} as never });
        await expect(claude.next()).rejects.toThrow('Claude (suscripción) no está disponible');
    });

    it('commercial: no Gemini CLI web search, chosen or automatic', async () => {
        expect(normalizeSearchEngine('gemini-cli')).toBe('gemini-cli');
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        vi.stubEnv('GEMINI_SEARCH_API_KEY', '');
        expect(normalizeSearchEngine('gemini-cli')).toBe('auto');
        // Without a Gemini key, "auto" used to fall back to the server's Gemini CLI session.
        const error = await performWebSearch('consulta', undefined, undefined, undefined, 'auto').then(() => null, (err: Error) => err);
        expect(error?.message ?? '').not.toContain('Gemini CLI');
        await expect(performWebSearch('consulta', undefined, undefined, undefined, 'gemini-cli')).rejects.toThrow('Gemini CLI');
    });
});
