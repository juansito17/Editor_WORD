export const GITHUB_COPILOT_MODEL_OPTIONS = [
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

export function normalizeGitHubCopilotModel(input?: unknown): GitHubCopilotModelId {
    const value = String(input ?? '').trim();
    if (GITHUB_COPILOT_MODEL_OPTIONS.includes(value as GitHubCopilotModelId)) {
        return value as GitHubCopilotModelId;
    }
    return DEFAULT_GITHUB_COPILOT_MODEL;
}