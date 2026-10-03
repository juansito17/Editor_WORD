import type { WebSearchModelId } from '@/lib/referenceTools';
import {
    buildWebSearchContext,
    generateSearchQueries,
    performWebSearch,
    type SearchProgressEvent,
    type WebSearchBackend,
} from '@/lib/searchService';
import { warn } from '@/lib/logger';

type ToolCallLike = {
    args: Record<string, unknown>;
};

type SendProgress = (data: object) => Promise<void>;
type AddStep = (chain: any, step: any) => unknown;

type RuntimeOptions = {
    provider?: string;
    codexManagedWebSearchEnabled?: boolean;
    webSearchBackend?: WebSearchBackend;
    zaiApiKey?: string;
    alternativeSearchApiKey?: string;
};

type RunWebSearchToolParams = {
    call: ToolCallLike;
    blocks: any[];
    apiKey: string | undefined;
    webSearchPrimaryModel: WebSearchModelId | undefined;
    send: SendProgress;
    userMessage: string;
    docTitle: string;
    chain?: any;
    disableEnrichment?: boolean;
    runtimeOptions?: RuntimeOptions;
    addStep: AddStep;
};

function normalizeTextForSearchRetry(value: string): string {
    const normalized = value.normalize('NFD').toLowerCase();
    let interim = '';

    for (const char of normalized) {
        const code = char.charCodeAt(0);
        if (code >= 0x0300 && code <= 0x036f) continue;

        const isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
        const isWhitespace = char === ' ' || char === '\n' || char === '\t' || char === '\r';
        interim += isAlphaNum || isWhitespace ? char : ' ';
    }

    return interim.replace(/\s+/g, ' ').trim();
}

function shouldRetryPlannerWebSearchWithGeneratedQueries(
    plannerQuery: string,
    userMessage: string,
    result: { sources?: Array<{ uri?: string }> },
): boolean {
    if ((result.sources?.length ?? 0) > 0) return false;
    const normalizedPlanner = normalizeTextForSearchRetry(plannerQuery);
    const normalizedUser = normalizeTextForSearchRetry(userMessage);
    return Boolean(normalizedPlanner) && normalizedPlanner === normalizedUser;
}

export async function runWebSearchTool(params: RunWebSearchToolParams): Promise<string> {
    const {
        call,
        blocks,
        apiKey,
        webSearchPrimaryModel,
        send,
        userMessage,
        docTitle,
        chain,
        disableEnrichment = false,
        runtimeOptions,
        addStep,
    } = params;

    if (runtimeOptions?.provider === 'openai-codex' && runtimeOptions.codexManagedWebSearchEnabled === false) {
        return 'Búsqueda web gestionada desactivada para Codex por configuración.';
    }

    const webSearchBackend = runtimeOptions?.webSearchBackend
        ?? (runtimeOptions?.provider === 'zai' ? 'zai' : 'auto');
    const webSearchApiKey = webSearchBackend === 'zai'
        ? runtimeOptions?.zaiApiKey?.trim()
        : ['serper', 'brave'].includes(webSearchBackend) ? runtimeOptions?.alternativeSearchApiKey : apiKey;
    const isZaiProvider = runtimeOptions?.provider === 'zai';
    const disableEnrichmentForZai = isZaiProvider ? true : (disableEnrichment ?? false);
    const disableWebSearchForZai = isZaiProvider ? true : (disableEnrichment ?? false);
    await send({ status: 'searching', disableWebSearch: disableWebSearchForZai });

    try {
        const plannerQuery = typeof call.args.query === 'string' ? call.args.query.trim() : '';
        let queries = plannerQuery
            ? [plannerQuery]
            : await generateSearchQueries({ userMessage, blocks, docTitle, apiKey });

        if (chain) {
            const searchStep = addStep(chain, {
                phase: 'execute',
                label: 'Búsqueda web',
                detail: queries.slice(0, 2).map(query => `"${query}"`).join(', '),
                toolName: 'web_search',
                status: 'running',
            });
            await send({ reasoning_step: searchStep });
        }

        const onSearchProgress = chain
            ? async (event: SearchProgressEvent) => {
                if (event.type === 'query_start') {
                    const step = addStep(chain, {
                        phase: 'execute',
                        label: `Buscando: "${event.query.slice(0, 60)}"`,
                        detail: `Query ${event.index + 1} de ${event.total}`,
                        toolName: 'web_search',
                        status: 'running',
                    });
                    await send({ reasoning_step: step });
                } else if (event.type === 'query_done') {
                    const step = addStep(chain, {
                        phase: 'execute',
                        label: `"${event.query.slice(0, 60)}"`,
                        detail: `${event.sources} fuente${event.sources !== 1 ? 's' : ''} encontrada${event.sources !== 1 ? 's' : ''}`,
                        toolName: 'web_search',
                        status: 'completed',
                    });
                    await send({ reasoning_step: step });
                } else if (event.type === 'enriching') {
                    try {
                        const host = new URL(event.url).hostname;
                        const step = addStep(chain, {
                            phase: 'execute',
                            label: `Leyendo fuente: ${host}`,
                            detail: host,
                            toolName: 'web_search',
                            status: 'running',
                        });
                        await send({ reasoning_step: step });
                    } catch { /* invalid URL, ignore */ }
                }
            }
            : undefined;

        let { result, mode } = await performWebSearch(
            queries,
            webSearchApiKey,
            webSearchPrimaryModel,
            onSearchProgress,
            webSearchBackend,
            false,
        );

        if (plannerQuery && shouldRetryPlannerWebSearchWithGeneratedQueries(plannerQuery, userMessage, result)) {
            const fallbackQueries = await generateSearchQueries({ userMessage, blocks, docTitle, apiKey });
            const dedupedFallback = fallbackQueries.filter(query =>
                normalizeTextForSearchRetry(query) !== normalizeTextForSearchRetry(plannerQuery),
            );
            if (dedupedFallback.length > 0) {
                if (chain) {
                    const fallbackStep = addStep(chain, {
                        phase: 'execute',
                        label: 'Búsqueda web refinada',
                        detail: `"${dedupedFallback[0]!.slice(0, 60)}"`,
                        toolName: 'web_search',
                        status: 'running',
                    });
                    await send({ reasoning_step: fallbackStep });
                }
                queries = dedupedFallback;
                ({ result, mode } = await performWebSearch(
                    queries,
                    webSearchApiKey,
                    webSearchPrimaryModel,
                    onSearchProgress,
                    webSearchBackend,
                    false,
                ));
            }
        }

        await send({ status: 'thinking' });
        await send({ llm_event: { type: 'sources', provider: webSearchBackend, sources: result.sources.map(source => ({ ...source, kind: mode === 'public' ? 'bibliographic' : 'web' })) } });
        return buildWebSearchContext(result, mode);
    } catch (e) {
        await send({ status: 'thinking' });
        warn('web_search tool failed:', e);
        return `La búsqueda seleccionada no pudo completarse: ${e instanceof Error ? e.message : 'error'}. Solicita cambiar el servicio manualmente; no inventes fuentes.`;
    }
}
