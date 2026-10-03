'use client';
import { useState } from 'react';
import type { ModelCapabilities } from '@/lib/llm/capabilities';

interface Entry { id: string; capabilities: ModelCapabilities; availability: string; }
export function ProviderCatalog({ provider, model, onSelect }: { provider: string; model: string; onSelect: (id: string) => void }) {
    const [entries, setEntries] = useState<Entry[]>([]);
    const [status, setStatus] = useState('Respaldo documentado: 02/10/2026. Disponibilidad de la cuenta pendiente.');
    const [busy, setBusy] = useState(false);
    const [endpoint, setEndpoint] = useState(() => typeof window !== 'undefined' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : 'zai-global');
    async function consult() {
        setBusy(true);
        try {
            const keyNames: Record<string, string> = { 'gemini-api': 'apa-gemini-api-key', deepseek: 'apa-deepseek-api-key', zai: 'apa-zai-api-key' };
            const body = { provider, apiKey: localStorage.getItem(keyNames[provider] || '') || undefined, githubToken: localStorage.getItem('apa-github-copilot-token') || undefined, codexToken: localStorage.getItem('apa-codex-token') || undefined, ollamaBaseUrl: localStorage.getItem('apa-ollama-base-url') || undefined, zaiEndpointId: endpoint };
            const response = await fetch('/api/provider-models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error);
            setEntries(result.models);
            setStatus(result.source === 'static' ? `${result.warning || 'Catálogo documentado.'} Acceso pendiente.` : 'Catálogo consultado. Las operaciones de la cuenta aún no se han probado.');
        } catch (error) { setStatus((error as Error).message); }
        finally { setBusy(false); }
    }
    const selected = entries.find(entry => entry.id === model);
    return <details className="mb-2 rounded border p-2 text-xs"><summary>Modelos y capacidades</summary><div className="mt-2 grid gap-2">
        {provider === 'zai' && <label>Endpoint Z.ai<select aria-label="Endpoint Z.ai" value={endpoint} className="mt-1 w-full rounded border bg-white p-1" onChange={event => { setEndpoint(event.target.value); localStorage.setItem('apa-zai-endpoint', event.target.value); setEntries([]); }}>{['zai-global', 'zai-cn', 'zai-coding-global', 'zai-coding-cn'].map(id => <option key={id}>{id}</option>)}</select></label>}
        <button type="button" disabled={busy} onClick={() => void consult()} className="rounded border p-1">{busy ? 'Consultando…' : 'Consultar catálogo (sin generación)'}</button>
        {entries.length > 0 && <label>Modelo de chat<select aria-label="Modelo del catálogo" value={model} className="mt-1 w-full rounded border bg-white p-1" onChange={event => onSelect(event.target.value)}>{[...new Set([model, ...entries.map(entry => entry.id)])].map(id => <option key={id}>{id}</option>)}</select></label>}
        {selected && <p>Entrada: {selected.capabilities.input.join(', ')}. Herramientas: {selected.capabilities.toolMode}. {selected.capabilities.supportsNativeWebSearch ? 'Búsqueda nativa disponible.' : ''}</p>}
        <p className="text-neutral-500">{status}</p>
    </div></details>;
}
