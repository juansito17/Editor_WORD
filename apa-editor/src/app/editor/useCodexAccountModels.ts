import { useEffect, useState } from 'react';

/**
 * The Codex models the signed-in ChatGPT plan serves, or null until known (or
 * when the account catalog is unavailable, in which case callers keep the
 * static list). One request per token for the whole page.
 */
const accountModelsByToken = new Map<string, Promise<string[] | null>>();

function fetchAccountModels(codexToken: string): Promise<string[] | null> {
    const cached = accountModelsByToken.get(codexToken);
    if (cached) return cached;
    const request = fetch('/api/codex-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codexToken: codexToken || undefined }),
    })
        .then(res => res.ok ? res.json() : null)
        .then((payload: { models?: Array<{ id?: string }>; source?: string } | null) => {
            if (payload?.source !== 'authenticated') return null;
            const models = (payload.models ?? []).map(model => model.id?.trim()).filter((id): id is string => Boolean(id));
            return models.length > 0 ? models : null;
        })
        .catch(() => null);
    accountModelsByToken.set(codexToken, request);
    // A failed lookup is retried next time instead of being cached.
    void request.then(models => { if (!models) accountModelsByToken.delete(codexToken); });
    return request;
}

export function useCodexAccountModels(enabled: boolean, codexToken = ''): string[] | null {
    const [models, setModels] = useState<string[] | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        void fetchAccountModels(codexToken.trim()).then(result => { if (!cancelled) setModels(result); });
        return () => { cancelled = true; };
    }, [enabled, codexToken]);
    return enabled ? models : null;
}
