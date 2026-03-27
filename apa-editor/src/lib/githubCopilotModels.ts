export const GITHUB_COPILOT_MODEL_OPTIONS = [
    // 0x Cost Models
    'gpt-4.1',
    'gpt-4o',
    'gpt-5-mini', // shown as GPT-5 mini
    'raptor-mini-preview',

    // Other Models
    'auto',
    'claude-opus-4.6',
    'claude-sonnet-4.6',
    'gpt-5.4',
    'claude-haiku-4.5',
    'gemini-2.5-pro',
    'gemini-3-flash-preview',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gpt-5.1',
    'gpt-5.1-codex',
    'gpt-5.1-codex-max',
    'gpt-5.1-codex-mini-preview',
    'gpt-5.2',
    'gpt-5.2-codex',
    'gpt-5.3-codex',
    'gpt-5.4-mini',
    'grok-code-fast-1',
] as const;

/**
 * Models that support X-High (extended) thinking mode via GitHub Copilot.
 * Updated with new models shown in the image.
 */
export const COPILOT_XHIGH_MODEL_IDS: ReadonlySet<string> = new Set([
    'gpt-5.1',
    'gpt-5.1-codex',
    'gpt-5.1-codex-max',
    'gpt-5.2',
    'gpt-5.2-codex',
    'gpt-5.3-codex',
    'gpt-5.4',
]);

export type GitHubCopilotModelId = typeof GITHUB_COPILOT_MODEL_OPTIONS[number];

export const DEFAULT_GITHUB_COPILOT_MODEL: GitHubCopilotModelId = 'auto';

const GITHUB_COPILOT_MODEL_ALIASES: Record<string, GitHubCopilotModelId> = {
    'gemini 3 flash (preview)': 'gemini-3-flash-preview',
    'gemini 3 pro (preview)': 'gemini-3-pro-preview',
    'gemini 3.1 pro (preview)': 'gemini-3.1-pro-preview',
    'raptor mini (preview)': 'raptor-mini-preview',
    'gpt-5.1-codex-mini (preview)': 'gpt-5.1-codex-mini-preview',
    'grok code fast 1': 'grok-code-fast-1',
    'claude opus 4.6': 'claude-opus-4.6',
    'claude sonnet 4.6': 'claude-sonnet-4.6',
    'claude haiku 4.5': 'claude-haiku-4.5',
    'gemini 2.5 pro': 'gemini-2.5-pro',
    'gpt-5 mini': 'gpt-5-mini',
    'gpt-5.4 mini': 'gpt-5.4-mini',
};

export function normalizeGitHubCopilotModel(input?: unknown): GitHubCopilotModelId {
    const value = String(input ?? '').trim();

    // Check aliases first (friendly names from the UI)
    const alias = GITHUB_COPILOT_MODEL_ALIASES[value.toLowerCase()];
    if (alias) {
        return alias;
    }

    if (GITHUB_COPILOT_MODEL_OPTIONS.includes(value as GitHubCopilotModelId)) {
        return value as GitHubCopilotModelId;
    }

    return DEFAULT_GITHUB_COPILOT_MODEL;
}