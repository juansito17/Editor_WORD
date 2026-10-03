export const GITHUB_COPILOT_MODEL_OPTIONS = [
    // Auto y modelos publicados actualmente por GitHub Copilot.
    'auto',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'claude-fable-5.1',
    'claude-opus-5',
    'claude-opus-5.5',
    'gemini-3.7-flash',
    'gemini-3.8-flash',
    'mai-code-1.1-flash',
    'kimi-k3',
    'grok-4.5',
    'grok-4.6',
    'grok-4.7',
    'gpt-5-mini',
    'gpt-5.3-codex',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.4-nano',
    'gpt-5.5',
    'gpt-5.6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'claude-fable-5',
    'claude-haiku-4.5',
    'claude-opus-4.8',
    'claude-sonnet-4.6',
    'claude-sonnet-5.5',
    'claude-sonnet-5',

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
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5-mini',
    'gpt-5.3-codex',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.5',
    'gpt-5.6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
]);

/**
 * Models that support X-High (extended) thinking mode via GitHub Copilot.
 * Se mantiene el esfuerzo de razonamiento compatible con el transporte actual.
 */
export const COPILOT_XHIGH_MODEL_IDS: ReadonlySet<string> = new Set([
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.3-codex',
    'gpt-5.4',
    'gpt-5.5',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
]);

const GITHUB_COPILOT_MODEL_ALIASES: Record<string, GitHubCopilotModelId> = {
    'gemini 3 flash': 'gemini-3.8-flash',
    'gemini 3.5 flash': 'gemini-3.8-flash',
    'gemini 3.6 flash': 'gemini-3.8-flash',
    'gemini 3.1 pro': 'gemini-3.8-flash',
    'gemini 3.5 pro': 'gemini-3.8-flash',
    'gemini 2.5 pro': 'gemini-3.8-flash',
    'raptor mini': 'mai-code-1.1-flash',
    'raptor mini (preview)': 'mai-code-1.1-flash',
    'claude fable 5': 'claude-fable-5',
    'claude opus 4.8': 'claude-opus-4.8',
    'claude sonnet 5': 'claude-sonnet-5',
    'claude opus 4.6': 'claude-opus-5',
    'claude sonnet 4.6': 'claude-sonnet-4.6',
    'claude haiku 4.5': 'claude-haiku-4.5',
    'gpt-5 mini': 'gpt-5-mini',
    'gpt-5.4 mini': 'gpt-5.4-mini',
    'gpt-5.6 sol': 'gpt-5.6-sol',
    'gpt-5.6 terra': 'gpt-5.6-terra',
    'gpt-5.6 luna': 'gpt-5.6-luna',
};

const GITHUB_COPILOT_LEGACY_MODEL_ALIASES: Record<string, GitHubCopilotModelId> = {
    'claude-opus-4.7': 'claude-opus-5.5',
    'gemini-3.5-flash': 'gemini-3.8-flash',
    'gemini-3.6-flash': 'gemini-3.8-flash',
    'kimi-k2.7-code': 'kimi-k3',
    'claude-opus-4.5': 'claude-opus-5',
    'claude-opus-4.6': 'claude-opus-5',
    'claude-sonnet-4.5': 'claude-sonnet-5',
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-3-flash': 'gemini-3.8-flash',
    'gemini-3.1-pro': 'gemini-3.8-flash',
    'mai-code-1-flash': 'mai-code-1.1-flash',
    'raptor-mini': 'mai-code-1.1-flash',
    'gpt-4.1': 'gpt-5.5',
    'gpt-4o': 'auto',
    'gpt-5.1': 'gpt-5.4',
    'gpt-5.1-codex': 'gpt-5.3-codex',
    'gpt-5.1-codex-max': 'gpt-5.3-codex',
    'gpt-5.1-codex-mini-preview': 'gpt-5.3-codex',
    'gpt-5.2': 'gpt-5.4',
    'gpt-5.2-codex': 'gpt-5.3-codex',
    'gpt-5.3-codex-spark': 'gpt-5.3-codex',
    'gpt-5.4-codex': 'gpt-5.3-codex',
    'gemini-3.5-pro': 'gemini-3.8-flash',
    'gemini-3.1-flash-lite': 'gemini-3.8-flash',
    'raptor-mini-preview': 'mai-code-1.1-flash',
    'grok-code-fast-1': 'gpt-5.3-codex',
};

export function normalizeGitHubCopilotModel(input?: unknown): GitHubCopilotModelId {
    const value = String(input ?? '').trim();

    // Check aliases first (friendly names from the UI)
    const alias = GITHUB_COPILOT_MODEL_ALIASES[value.toLowerCase()];
    if (alias) {
        return alias;
    }

    const friendlyId = (GITHUB_COPILOT_MODEL_OPTIONS as readonly string[]).find(id => id.replace(/-/g, ' ') === value.toLowerCase());
    if (friendlyId) return friendlyId as GitHubCopilotModelId;

    const legacyAlias = GITHUB_COPILOT_LEGACY_MODEL_ALIASES[value.toLowerCase()];
    if (legacyAlias) return legacyAlias;

    if (GITHUB_COPILOT_MODEL_OPTIONS.includes(value as GitHubCopilotModelId)) {
        return value as GitHubCopilotModelId;
    }
    // Authenticated catalogs may introduce IDs before the dated static list.
    if (/^(?:gpt-\d|claude-|gemini-\d|kimi-|mai-)[a-zA-Z0-9._-]*$/.test(value)) return value as GitHubCopilotModelId;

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
