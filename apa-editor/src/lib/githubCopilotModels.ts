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
    'gemini-3.5-flash',
    'gemini-3.5-pro',
    'gemini-3.1-pro',
    'gemini-3.1-flash-lite',
    'gemini-2.5-pro',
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

export type GitHubCopilotModelId = typeof GITHUB_COPILOT_MODEL_OPTIONS[number];
export type GitHubCopilotReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const DEFAULT_GITHUB_COPILOT_MODEL: GitHubCopilotModelId = 'auto';
export const DEFAULT_GITHUB_COPILOT_REASONING_EFFORT: GitHubCopilotReasoningEffort = 'medium';

/**
 * Models that expose the Copilot "Thinking Effort" submenu.
 * Non-reasoning models such as GPT-4.1 / GPT-4o should not receive this field.
 */
export const COPILOT_REASONING_MODEL_IDS: ReadonlySet<string> = new Set([
    'gpt-5-mini',
    'gpt-5.1',
    'gpt-5.1-codex',
    'gpt-5.1-codex-max',
    'gpt-5.1-codex-mini-preview',
    'gpt-5.2',
    'gpt-5.2-codex',
    'gpt-5.3-codex',
    'gpt-5.4',
    'gpt-5.4-mini',
]);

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

const GITHUB_COPILOT_MODEL_ALIASES: Record<string, GitHubCopilotModelId> = {
    'gemini 3.5 flash': 'gemini-3.5-flash',
    'gemini 3.5 pro': 'gemini-3.5-pro',
    'gemini 3.1 pro': 'gemini-3.1-pro',
    'gemini 3.1 flash lite': 'gemini-3.1-flash-lite',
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

export function supportsGitHubCopilotReasoningEffort(model?: unknown): boolean {
    return COPILOT_REASONING_MODEL_IDS.has(normalizeGitHubCopilotModel(model));
}

export function getGitHubCopilotReasoningEffortOptions(model?: unknown): GitHubCopilotReasoningEffort[] {
    const normalizedModel = normalizeGitHubCopilotModel(model);
    if (!COPILOT_REASONING_MODEL_IDS.has(normalizedModel)) return [];
    return COPILOT_XHIGH_MODEL_IDS.has(normalizedModel)
        ? ['low', 'medium', 'high', 'xhigh']
        : ['low', 'medium', 'high'];
}

export function normalizeGitHubCopilotReasoningEffort(
    model?: unknown,
    input?: unknown,
): GitHubCopilotReasoningEffort | undefined {
    const options = getGitHubCopilotReasoningEffortOptions(model);
    if (options.length === 0) return undefined;

    const value = input === 'very_high' ? 'xhigh' : String(input ?? '').trim();
    return options.includes(value as GitHubCopilotReasoningEffort)
        ? value as GitHubCopilotReasoningEffort
        : DEFAULT_GITHUB_COPILOT_REASONING_EFFORT;
}
