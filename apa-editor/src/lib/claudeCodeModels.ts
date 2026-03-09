export const CLAUDE_CODE_MODEL_OPTIONS = [
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-haiku-4-5',
    'sonnet',
    'opus',
] as const;

export type ClaudeCodeModelId = typeof CLAUDE_CODE_MODEL_OPTIONS[number];

export const DEFAULT_CLAUDE_CODE_MODEL = 'claude-sonnet-4-6';
