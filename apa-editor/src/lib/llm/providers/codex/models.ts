import { DEFAULT_CODEX_MODEL_ID } from '../../modelCatalog';
import { createHash } from 'node:crypto';
export { DEFAULT_CODEX_MODEL_ID } from '../../modelCatalog';

export type CodexModelInfo = {
    id: string;
    label: string;
    reasoning: boolean;
    input: Array<'text' | 'image'>;
    contextWindow?: number;
    maxOutputTokens?: number;
};

/** Client identity the Codex backend expects; its model catalog requires the version. */
export const CODEX_CLIENT_ORIGINATOR = 'codex_cli_rs';
export const CODEX_CLIENT_VERSION = '0.144.5';

const OPENCLAW_CODEX_CONTEXT_WINDOW = 272_000;
const OPENCLAW_CODEX_MAX_OUTPUT_TOKENS = 128_000;

export const STATIC_CODEX_MODELS: CodexModelInfo[] = [
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', reasoning: true, input: ['text', 'image'], contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol', reasoning: true, input: ['text', 'image'], contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    { id: 'gpt-6-astra', label: 'GPT-6 Astra', reasoning: true, input: ['text', 'image'], contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', reasoning: true, input: ['text', 'image'], contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    { id: 'gpt-5.6', label: 'gpt-5.6', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.6-terra', label: 'gpt-5.6-terra', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.5', label: 'gpt-5.5', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.4', label: 'gpt-5.4', reasoning: true, input: ['text', 'image'], contextWindow: OPENCLAW_CODEX_CONTEXT_WINDOW, maxOutputTokens: OPENCLAW_CODEX_MAX_OUTPUT_TOKENS },
    { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini', reasoning: true, input: ['text', 'image'] },
    { id: 'gpt-5.4-nano', label: 'gpt-5.4-nano', reasoning: false, input: ['text', 'image'] },
    { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex', reasoning: true, input: ['text', 'image'] },
    { id: 'gpt-5.2-codex', label: 'gpt-5.2-codex', reasoning: true, input: ['text', 'image'] },
    { id: 'gpt-5.2', label: 'gpt-5.2', reasoning: true, input: ['text', 'image'] },
    { id: 'gpt-5.1', label: 'gpt-5.1', reasoning: true, input: ['text', 'image'] },
    { id: 'gpt-4.1', label: 'gpt-4.1', reasoning: false, input: ['text', 'image'] },
    { id: 'o3', label: 'o3', reasoning: true, input: ['text'] },
];

const LEGACY_MODEL_ALIASES: Record<string, string> = {
    'gpt-5.5-pro': 'gpt-5.5',
    'gpt-5.4-codex': 'gpt-5.4',
    'gpt-5.3': 'gpt-5.4',
    'gpt-5.3-codex-spark': 'gpt-5.3-codex',
};

const dynamicModelCache = new Map<string, { fetchedAt: number; models: CodexModelInfo[] }>();

function parseConfiguredModels(value: string | undefined): CodexModelInfo[] {
    if (!value?.trim()) return [];
    return value
        .split(',')
        .map(item => item.trim())
        .filter(Boolean)
        .map(id => ({ id: normalizeCodexModelId(id), label: normalizeCodexModelId(id), reasoning: true, input: ['text', 'image'] as Array<'text' | 'image'> }));
}

function normalizeModelRecord(record: unknown): CodexModelInfo | null {
    if (!record || typeof record !== 'object') return null;
    const obj = record as Record<string, unknown>;
    // The account catalog lists internal models too; only listed ones are offered.
    if (obj.visibility === 'hide' || obj.supported_in_api === false) return null;
    const rawId = [obj.slug, obj.id, obj.name].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
    if (!rawId) return null;
    const id = normalizeCodexModelId(rawId);
    const modalities = Array.isArray(obj.input) ? obj.input : Array.isArray(obj.input_modalities) ? obj.input_modalities : ['text', 'image'];
    const input = modalities.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image');
    const contextWindow = typeof obj.contextWindow === 'number' ? obj.contextWindow : typeof obj.context_window === 'number' ? obj.context_window : undefined;
    return {
        id,
        label: typeof obj.display_name === 'string' ? obj.display_name : typeof obj.label === 'string' ? obj.label : id,
        reasoning: obj.reasoning !== false,
        input: input.length > 0 ? input : ['text'],
        contextWindow,
        maxOutputTokens: typeof obj.maxOutputTokens === 'number' ? obj.maxOutputTokens : undefined,
    };
}

export function normalizeCodexModelId(model: string | undefined): string {
    const trimmed = model?.trim() || DEFAULT_CODEX_MODEL_ID;
    return LEGACY_MODEL_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export async function discoverCodexModels(options?: {
    token?: string;
    accountId?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    cacheTtlMs?: number;
    onSource?: (source: 'static' | 'authenticated') => void;
}): Promise<CodexModelInfo[]> {
    const configured = parseConfiguredModels(process.env.OPENAI_CODEX_MODELS);
    const fallback = configured.length > 0 ? configured : STATIC_CODEX_MODELS;
    const cacheTtlMs = options?.cacheTtlMs ?? 10 * 60_000;
    const token = options?.token?.trim();
    if (!token) { options?.onSource?.('static'); return fallback; }

    const fetchImpl = options?.fetchImpl ?? fetch;
    const baseUrl = (options?.baseUrl ?? 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, '');
    const cacheKey = createHash('sha256').update(`codex:${baseUrl}:${token}`).digest('hex');
    const cachedDynamicModels = dynamicModelCache.get(cacheKey);
    if (cachedDynamicModels && Date.now() - cachedDynamicModels.fetchedAt < cacheTtlMs) { options?.onSource?.('authenticated'); return cachedDynamicModels.models; }
    try {
        const res = await fetchImpl(`${baseUrl}/models?client_version=${CODEX_CLIENT_VERSION}`, {
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                originator: CODEX_CLIENT_ORIGINATOR,
                version: CODEX_CLIENT_VERSION,
                'User-Agent': `${CODEX_CLIENT_ORIGINATOR}/${CODEX_CLIENT_VERSION}`,
                ...(options?.accountId ? { 'ChatGPT-Account-Id': options.accountId } : {}),
            },
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) { options?.onSource?.('static'); return fallback; }
        const parsed = await res.json() as unknown;
        const records = Array.isArray(parsed)
            ? parsed
            : Array.isArray((parsed as { data?: unknown })?.data)
                ? (parsed as { data: unknown[] }).data
                : Array.isArray((parsed as { models?: unknown })?.models)
                    ? (parsed as { models: unknown[] }).models
                    : [];
        const models = [...records]
            .sort((a: any, b: any) => Number(a?.priority ?? 0) - Number(b?.priority ?? 0))
            .map(normalizeModelRecord)
            .filter((item): item is CodexModelInfo => Boolean(item));
        if (models.length === 0) { options?.onSource?.('static'); return fallback; }
        if (dynamicModelCache.size >= 100) dynamicModelCache.delete(dynamicModelCache.keys().next().value!);
        dynamicModelCache.set(cacheKey, { fetchedAt: Date.now(), models });
        options?.onSource?.('authenticated');
        return models;
    } catch {
        options?.onSource?.('static');
        return fallback;
    }
}

export function isKnownCodexModel(model: string, models: CodexModelInfo[] = STATIC_CODEX_MODELS): boolean {
    const normalized = normalizeCodexModelId(model);
    return models.some(item => item.id === normalized);
}

