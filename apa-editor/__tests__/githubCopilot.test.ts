import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    buildCopilotIdeHeaders,
    deriveCopilotApiBaseUrlFromToken,
    extractCopilotTextFromCompletion,
    extractCopilotToolCalls,
    resolveCopilotApiToken,
    resolveCopilotChatCompletionUrls,
    resolveGitHubTokenFromSources,
} from '../src/lib/githubCopilot';
import {
    COPILOT_REASONING_MODEL_IDS,
    COPILOT_XHIGH_MODEL_IDS,
    DEFAULT_GITHUB_COPILOT_MODEL,
    DEFAULT_GITHUB_COPILOT_REASONING_EFFORT,
    getGitHubCopilotReasoningEffortOptions,
    normalizeGitHubCopilotReasoningEffort,
    normalizeGitHubCopilotModel,
    supportsGitHubCopilotReasoningEffort,
} from '../src/lib/githubCopilotModels';

describe('githubCopilot utils', () => {
    it('derives the api base url from the proxy endpoint in the token', () => {
        const token = 'abc123;proxy-ep=proxy.individual.githubcopilot.com;foo=bar';
        expect(deriveCopilotApiBaseUrlFromToken(token)).toBe('https://api.individual.githubcopilot.com');
    });

    it('extracts text from OpenAI-compatible completions', () => {
        const payload = {
            choices: [
                {
                    message: {
                        content: [
                            { type: 'text', text: 'Hola ' },
                            { type: 'text', text: 'mundo' },
                        ],
                    },
                },
            ],
        };

        expect(extractCopilotTextFromCompletion(payload)).toBe('Hola mundo');
    });

    it('extracts tool calls and parses JSON arguments', () => {
        const payload = {
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                function: {
                                    name: 'verify_links',
                                    arguments: '{"urls":[]}',
                                },
                            },
                        ],
                    },
                },
            ],
        };

        expect(extractCopilotToolCalls(payload)).toEqual([
            {
                name: 'verify_links',
                args: { urls: [] },
            },
        ]);
    });

    it('falls back to the default model (auto) when the input is unknown', () => {
        expect(normalizeGitHubCopilotModel('modelo-inexistente')).toBe('auto');
        expect(normalizeGitHubCopilotModel('modelo-inexistente')).toBe(DEFAULT_GITHUB_COPILOT_MODEL);
    });

    it('accepts "auto" as a valid copilot model (auto model selection)', () => {
        expect(normalizeGitHubCopilotModel('auto')).toBe('auto');
    });

    it('accepts gpt-5-mini as a valid copilot model', () => {
        expect(normalizeGitHubCopilotModel('gpt-5-mini')).toBe('gpt-5-mini');
    });

    it('accepts current Gemini model ids and migrates retired ids', () => {
        expect(normalizeGitHubCopilotModel('gemini-3.6-flash')).toBe('gemini-3.6-flash');
        expect(normalizeGitHubCopilotModel('gemini-3.5-flash')).toBe('gemini-3.5-flash');
        expect(normalizeGitHubCopilotModel('gemini-3.5-pro')).toBe('gemini-3.8-flash');
    });

    it('normalizes friendly Gemini model names from the UI to supported ids', () => {
        expect(normalizeGitHubCopilotModel('gemini 3.6 flash')).toBe('gemini-3.6-flash');
        expect(normalizeGitHubCopilotModel('gemini 3.5 flash')).toBe('gemini-3.5-flash');
        expect(normalizeGitHubCopilotModel('gemini 3.5 pro')).toBe('gemini-3.8-flash');
    });

    it('accepts current GPT models and migrates retired ids', () => {
        expect(normalizeGitHubCopilotModel('gpt-5.4')).toBe('gpt-5.4');
        expect(normalizeGitHubCopilotModel('gpt-5.3-codex')).toBe('gpt-5.3-codex');
        expect(normalizeGitHubCopilotModel('gpt-5.1')).toBe('gpt-5.4');
    });

    it('normalizes UI friendly names into corresponding IDs', () => {
        expect(normalizeGitHubCopilotModel('Raptor mini (Preview)')).toBe('mai-code-1.1-flash');
        expect(normalizeGitHubCopilotModel('GPT-5 mini')).toBe('gpt-5-mini');
    });

    it('identifies X-High thinking models correctly (COPILOT_XHIGH_MODEL_IDS)', () => {
        expect(COPILOT_XHIGH_MODEL_IDS.has('gpt-5.3-codex')).toBe(true);
        expect(COPILOT_XHIGH_MODEL_IDS.has('gpt-5.6-sol')).toBe(true);
        expect(COPILOT_XHIGH_MODEL_IDS.has('gpt-4o')).toBe(false);
        expect(COPILOT_XHIGH_MODEL_IDS.has('claude-sonnet-4.6')).toBe(false);
    });

    it('identifies reasoning-capable models correctly', () => {
        expect(COPILOT_REASONING_MODEL_IDS.has('gpt-5-mini')).toBe(true);
        expect(supportsGitHubCopilotReasoningEffort('gpt-5.4')).toBe(true);
        expect(supportsGitHubCopilotReasoningEffort('gpt-4o')).toBe(false);
    });

    it('returns the allowed effort levels for each model', () => {
        expect(getGitHubCopilotReasoningEffortOptions('gpt-5.4')).toEqual(['low', 'medium', 'high', 'xhigh']);
        expect(getGitHubCopilotReasoningEffortOptions('gpt-5-mini')).toEqual(['low', 'medium', 'high']);
        expect(getGitHubCopilotReasoningEffortOptions('gpt-4.1')).toEqual(['low', 'medium', 'high', 'xhigh']);
    });

    it('normalizes effort values according to model capabilities', () => {
        expect(normalizeGitHubCopilotReasoningEffort('gpt-5.4', 'xhigh')).toBe('xhigh');
        expect(normalizeGitHubCopilotReasoningEffort('gpt-5-mini', 'xhigh')).toBe(DEFAULT_GITHUB_COPILOT_REASONING_EFFORT);
        expect(normalizeGitHubCopilotReasoningEffort('gpt-4o', 'high')).toBeUndefined();
        expect(normalizeGitHubCopilotReasoningEffort('gpt-5.2', 'very_high')).toBe('xhigh');
    });

    it('uses an environment token when no explicit GitHub token is provided', () => {
        expect(resolveGitHubTokenFromSources({ env: { GH_TOKEN: 'gh-env-token' } as unknown as NodeJS.ProcessEnv })).toEqual({
            token: 'gh-env-token',
            source: 'env:GH_TOKEN',
        });
    });

    it('prefers COPILOT_GITHUB_TOKEN over GH_TOKEN and GITHUB_TOKEN (openclaw priority order)', () => {
        expect(resolveGitHubTokenFromSources({
            env: {
                COPILOT_GITHUB_TOKEN: 'copilot-specific-token',
                GH_TOKEN: 'gh-env-token',
                GITHUB_TOKEN: 'github-token',
            } as unknown as NodeJS.ProcessEnv,
        })).toEqual({
            token: 'copilot-specific-token',
            source: 'env:COPILOT_GITHUB_TOKEN',
        });
    });

    it('uses a valid cached copilot token without requiring a GitHub token', async () => {
        const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-cache-'));
        const cachePath = path.join(cacheDir, 'github-copilot.token.json');

        await fs.writeFile(cachePath, JSON.stringify({
            token: 'cached-token;proxy-ep=proxy.individual.githubcopilot.com',
            expiresAt: Date.now() + 60 * 60 * 1000,
            updatedAt: Date.now(),
        }), 'utf8');

        const resolved = await resolveCopilotApiToken({ cachePath });
        expect(resolved.source).toBe(`cache:${cachePath}`);
        expect(resolved.baseUrl).toBe('https://api.individual.githubcopilot.com');
    });

    it('tries both copilot completion route variants', () => {
        expect(resolveCopilotChatCompletionUrls('https://api.individual.githubcopilot.com')).toEqual([
            'https://api.individual.githubcopilot.com/chat/completions',
            'https://api.individual.githubcopilot.com/v1/chat/completions',
        ]);
    });

    it('includes IDE auth headers required by copilot completions', () => {
        expect(buildCopilotIdeHeaders()).toMatchObject({
            'Editor-Version': expect.stringMatching(/^vscode\//),
            'Editor-Plugin-Version': expect.stringMatching(/^github\.copilot-chat\//),
            'User-Agent': expect.stringMatching(/^GitHubCopilotChat\//),
            'OpenAI-Intent': 'conversation-panel',
            'Copilot-Integration-Id': 'vscode-chat',
        });
    });

    it('explains that 404 usually means the GitHub token is not compatible with copilot_internal', async () => {
        await expect(resolveCopilotApiToken({
            githubToken: 'ghp_test_token',
            fetchImpl: async () => new Response('{"message":"Not Found"}', {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
            }) as Response,
            cachePath: path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-cache-')), 'github-copilot.token.json'),
        })).rejects.toThrow(/PAT clásico|fine-grained|copilot_internal/i);
    });
});
