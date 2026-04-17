const KEY_SPLIT_RE = /[\s,;]+/g;

function splitGeminiKeyInput(value?: string | null): string[] {
    const trimmed = value?.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('{')) return [trimmed];
    return trimmed
        .split(KEY_SPLIT_RE)
        .map(part => part.trim())
        .filter(Boolean);
}

function collectPrefixedGeminiKeys(env: NodeJS.ProcessEnv): string[] {
    const keys: string[] = [];
    for (const [name, value] of Object.entries(env)) {
        if (!name.startsWith('GEMINI_API_KEY_')) continue;
        keys.push(...splitGeminiKeyInput(value));
    }
    return keys;
}

export function collectGeminiApiKeys(
    explicitApiKey?: string,
    env: NodeJS.ProcessEnv = process.env,
): string[] {
    const seen = new Set<string>();
    const ordered: string[] = [];

    const add = (value?: string | null) => {
        for (const candidate of splitGeminiKeyInput(value)) {
            if (seen.has(candidate)) continue;
            seen.add(candidate);
            ordered.push(candidate);
        }
    };

    add(explicitApiKey);
    add(env.GEMINI_API_KEYS);
    add(env.GEMINI_API_KEY);
    for (const candidate of collectPrefixedGeminiKeys(env)) add(candidate);
    add(env.GOOGLE_API_KEY);

    return ordered;
}

export function resolveGeminiApiKey(
    explicitApiKey?: string,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    return collectGeminiApiKeys(explicitApiKey, env)[0];
}

export function hasGeminiApiKey(
    explicitApiKey?: string,
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return collectGeminiApiKeys(explicitApiKey, env).length > 0;
}

export function parseGeminiAuth(apiKey: string): { headers: Record<string, string> } {
    const trimmed = apiKey.trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed = JSON.parse(trimmed) as { token?: string };
            if (typeof parsed.token === 'string' && parsed.token.trim()) {
                return {
                    headers: {
                        Authorization: `Bearer ${parsed.token.trim()}`,
                        'Content-Type': 'application/json',
                    },
                };
            }
        } catch {
            // Fall back to plain API key auth.
        }
    }

    return {
        headers: {
            'x-goog-api-key': trimmed,
            'Content-Type': 'application/json',
        },
    };
}
