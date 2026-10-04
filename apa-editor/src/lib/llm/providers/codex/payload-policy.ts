import type {
    OpenAICodexNativeSearchContextSize,
    OpenAICodexNativeSearchMode,
    OpenAICodexReasoningEffort,
    OpenAICodexTextVerbosity,
} from '../openai-codex';

export type CodexPayloadPolicyOptions = {
    reasoningEffort: OpenAICodexReasoningEffort;
    textVerbosity: OpenAICodexTextVerbosity;
    serviceTier?: 'auto' | 'default' | 'flex' | 'priority';
    promptCacheKey?: string;
    previousResponseId?: string;
    nativeWebSearchEnabled?: boolean;
    nativeWebSearchMode?: OpenAICodexNativeSearchMode;
    nativeWebSearchAllowedDomains?: string[];
    nativeWebSearchContextSize?: OpenAICodexNativeSearchContextSize;
    nativeWebSearchUserLocation?: CodexNativeWebSearchUserLocation;
    requestedTools?: unknown[];
};

export type CodexNativeWebSearchUserLocation = {
    country?: string;
    region?: string;
    city?: string;
    timezone?: string;
};

function normalizeString(value: unknown): string | undefined {
    return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function normalizeCodexNativeWebSearchUserLocation(value: unknown): CodexNativeWebSearchUserLocation | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const location = {
        country: normalizeString(record.country),
        region: normalizeString(record.region),
        city: normalizeString(record.city),
        timezone: normalizeString(record.timezone),
    };
    return location.country || location.region || location.city || location.timezone
        ? location
        : undefined;
}

export function normalizeCodexServiceTier(value: unknown): 'auto' | 'default' | 'flex' | 'priority' | undefined {
    return value === 'auto' || value === 'default' || value === 'flex' || value === 'priority'
        ? value
        : undefined;
}

/**
 * Tool schemas go to Codex as declared, in non-strict mode. Strict mode would
 * make every optional field required and close every object: free-form fields
 * such as a block's `metadata` could then only be `{}`, and the model would
 * have to invent values for the operation fields it does not use.
 */
function normalizeToolJsonSchema(schema: unknown): Record<string, unknown> {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
        return { type: 'object', properties: {} };
    }
    const normalized: Record<string, unknown> = { ...(schema as Record<string, unknown>) };
    if (normalized.properties && typeof normalized.properties === 'object' && !Array.isArray(normalized.properties)) {
        normalized.properties = Object.fromEntries(
            Object.entries(normalized.properties as Record<string, unknown>).map(([key, value]) => [key, normalizeToolJsonSchema(value)]),
        );
    }
    if (normalized.items) normalized.items = normalizeToolJsonSchema(normalized.items);
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
        if (Array.isArray(normalized[key])) normalized[key] = (normalized[key] as unknown[]).map(normalizeToolJsonSchema);
    }
    // The API rejects a schema node without a type.
    if (!normalized.type && !normalized.anyOf && !normalized.oneOf && !normalized.allOf && !normalized.enum) {
        normalized.type = normalized.properties ? 'object' : 'string';
    }
    return normalized;
}

function normalizeFunctionTool(tool: unknown): unknown | null {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return null;
    const candidate = tool as Record<string, any>;
    const source = candidate.function && typeof candidate.function === 'object'
        ? candidate.function
        : candidate;
    const name = normalizeString(source.name);
    if (!name) return null;
    if (candidate.type && candidate.type !== 'function') return null;
    const params = source.parameters && typeof source.parameters === 'object'
        ? source.parameters
        : { type: 'object', properties: {} };
    return {
        type: 'function',
        name,
        description: normalizeString(source.description) ?? '',
        strict: false,
        parameters: { ...normalizeToolJsonSchema(params), type: 'object' },
    };
}

export function applyCodexPayloadPolicy(payload: Record<string, unknown>, options: CodexPayloadPolicyOptions): Record<string, unknown> {
    payload.reasoning = { effort: options.reasoningEffort, summary: 'auto' };
    payload.text = { verbosity: options.textVerbosity };
    payload.stream = true;
    payload.store = false;
    payload.include = ['reasoning.encrypted_content'];

    if (options.promptCacheKey?.trim()) {
        payload.prompt_cache_key = options.promptCacheKey.trim();
    } else {
        delete payload.prompt_cache_key;
    }

    if (options.previousResponseId?.trim()) {
        payload.previous_response_id = options.previousResponseId.trim();
    } else {
        delete payload.previous_response_id;
    }

    if (options.serviceTier) {
        payload.service_tier = options.serviceTier;
    }

    const finalTools = Array.isArray(options.requestedTools)
        ? options.requestedTools.map(normalizeFunctionTool).filter((tool): tool is Record<string, unknown> => Boolean(tool))
        : [];

    if (options.nativeWebSearchEnabled) {
        const tool: Record<string, unknown> = {
            type: 'web_search',
            external_web_access: options.nativeWebSearchMode === 'live',
        };
        if (options.nativeWebSearchAllowedDomains?.length) {
            tool.filters = { allowed_domains: options.nativeWebSearchAllowedDomains };
        }
        if (options.nativeWebSearchContextSize) {
            tool.search_context_size = options.nativeWebSearchContextSize;
        }
        if (options.nativeWebSearchUserLocation) {
            tool.user_location = {
                type: 'approximate',
                ...options.nativeWebSearchUserLocation,
            };
        }
        finalTools.push(tool);
    }

    if (finalTools.length > 0) {
        payload.tools = finalTools;
        payload.tool_choice = 'auto';
        payload.parallel_tool_calls = true;
    } else {
        delete payload.tools;
        delete payload.tool_choice;
        delete payload.parallel_tool_calls;
    }

    return payload;
}

export function isInvalidCodexReplayError(errorText: string): boolean {
    return /previous_response_id|response.*not.*found|invalid.*response|expired|item.*not.*found/i.test(errorText);
}
