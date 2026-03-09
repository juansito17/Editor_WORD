export const GITHUB_COPILOT_MODEL_OPTIONS = [
    'gemini-3-flash-preview',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gpt-5-mini',
    'claude-sonnet-4.6',
    'claude-sonnet-4.5',
    'gpt-4o',
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'o1',
    'o1-mini',
    'o3-mini',
] as const;

export type GitHubCopilotModelId = typeof GITHUB_COPILOT_MODEL_OPTIONS[number];

export const DEFAULT_GITHUB_COPILOT_MODEL: GitHubCopilotModelId = 'gpt-4o';

const GITHUB_COPILOT_MODEL_ALIASES: Record<string, GitHubCopilotModelId> = {
    'gemini 3 flash (preview)': 'gemini-3-flash-preview',
    'gemini 3 pro (preview)': 'gemini-3-pro-preview',
    'gemini 3.1 pro (preview)': 'gemini-3.1-pro-preview',
};

export function normalizeGitHubCopilotModel(input?: unknown): GitHubCopilotModelId {
    const value = String(input ?? '').trim();
    if (GITHUB_COPILOT_MODEL_OPTIONS.includes(value as GitHubCopilotModelId)) {
        return value as GitHubCopilotModelId;
    }

    const alias = GITHUB_COPILOT_MODEL_ALIASES[value.toLowerCase()];
    if (alias) {
        return alias;
    }

    return DEFAULT_GITHUB_COPILOT_MODEL;
}