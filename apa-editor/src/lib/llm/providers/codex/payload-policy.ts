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

function normalizeStrictJsonSchema(schema: unknown): Record<string, unknown> {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
        return {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
        };
    }

    const source = schema as Record<string, unknown>;
    const normalized: Record<string, unknown> = { ...source };

    if (normalized.properties && typeof normalized.properties === 'object' && !Array.isArray(normalized.properties)) {
        const properties = normalized.properties as Record<string, unknown>;
        const normalizedProperties: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(properties)) {
            normalizedProperties[key] = normalizeStrictJsonSchema(value);
        }
        normalized.properties = normalizedProperties;
        normalized.required = Object.keys(normalizedProperties);
        normalized.additionalProperties = false;
    }

    if (normalized.items) {
        normalized.items = normalizeStrictJsonSchema(normalized.items);
    }

    if (Array.isArray(normalized.anyOf)) {
        normalized.anyOf = normalized.anyOf.map(normalizeStrictJsonSchema);
    }
    if (Array.isArray(normalized.oneOf)) {
        normalized.oneOf = normalized.oneOf.map(normalizeStrictJsonSchema);
    }
    if (Array.isArray(normalized.allOf)) {
        normalized.allOf = normalized.allOf.map(normalizeStrictJsonSchema);
    }

    if (normalized.type === 'object') {
        if (!normalized.properties || typeof normalized.properties !== 'object' || Array.isArray(normalized.properties)) {
            normalized.properties = {};
        }
        if (!Array.isArray(normalized.required)) {
            normalized.required = Object.keys(normalized.properties as Record<string, unknown>);
        }
        normalized.additionalProperties = false;
    }

    if (!normalized.type && !normalized.properties) {
        normalized.type = 'object';
        normalized.properties = {};
        normalized.required = [];
        normalized.additionalProperties = false;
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
        strict: true,
        parameters: normalizeStrictJsonSchema(params),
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
