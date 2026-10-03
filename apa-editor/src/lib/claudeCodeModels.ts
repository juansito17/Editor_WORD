export const CLAUDE_CODE_MODEL_OPTIONS = [
    'claude-sonnet-5-5',
    'claude-fable-5-1',
    'claude-opus-5-5',
    'claude-fable-5',
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-haiku-4-5',
    'sonnet',
    'opus',
    'haiku',
] as const;

export type ClaudeCodeModelId = typeof CLAUDE_CODE_MODEL_OPTIONS[number];

export const DEFAULT_CLAUDE_CODE_MODEL: ClaudeCodeModelId = 'claude-sonnet-5';

const CLAUDE_CODE_MODEL_ALIASES: Record<string, ClaudeCodeModelId> = {
    'claude-sonnet-4-6': 'claude-sonnet-5',
    'claude-opus-4-6': 'claude-opus-5',
    'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
};

export function normalizeClaudeCodeModel(input?: unknown): ClaudeCodeModelId {
    const value = String(input ?? '').trim();
    const alias = CLAUDE_CODE_MODEL_ALIASES[value.toLowerCase()];
    if (alias) return alias;
    return (CLAUDE_CODE_MODEL_OPTIONS as readonly string[]).includes(value)
        ? value as ClaudeCodeModelId
        : DEFAULT_CLAUDE_CODE_MODEL;
}
