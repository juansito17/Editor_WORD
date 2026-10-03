'use client';
import { useState } from 'react';
import { officialModels, readOfficialConfig, type OfficialProvider } from '@/lib/media/clientConfig';

export function OfficialApiSettings({ provider }: { provider: OfficialProvider }) {
    const [config, setConfig] = useState(() => readOfficialConfig(provider));
    const [models, setModels] = useState<readonly string[]>(officialModels(provider));
    const [status, setStatus] = useState('Catálogo documentado al 02/10/2026. Acceso de la cuenta pendiente.');
    const keyField = provider === 'openai-api' ? 'openaiApiKey' : 'anthropicApiKey';
    function update(field: string, value: string | boolean) {
        const next = { ...config, [field]: value }; setConfig(next);
        sessionStorage.setItem(`apa-${provider}-${field === keyField ? 'chat-key' : field === 'apiModel' ? 'chat-model' : 'native-search'}`, String(value));
    }
    async function catalog() {
        setStatus('Consultando catálogo…');
        try {
            const response = await fetch('/api/provider-models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider, ...config }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error);
            setModels(result.models.map((item: { id: string }) => item.id));
            setStatus(result.source === 'authenticated' ? 'Catálogo autenticado consultado. La generación aún no se ha probado.' : `${result.warning || 'Usando catálogo documentado.'} Disponibilidad pendiente.`);
        } catch (error) { setStatus((error as Error).message); }
    }
    const selected = String(config.apiModel || officialModels(provider)[0]);
    return <div className="mt-3 flex flex-col gap-2 text-sm">
        <label>Clave de chat de {provider === 'openai-api' ? 'OpenAI' : 'Anthropic'}
            <input aria-label={`Clave de chat ${provider}`} type="password" autoComplete="off" value={String(config[keyField] || '')} onChange={event => update(keyField, event.target.value)} className="mt-1 w-full rounded border p-2" />
        </label>
        <label>Modelo de chat
            <select aria-label={`Modelo de chat ${provider}`} value={selected} onChange={event => update('apiModel', event.target.value)} className="mt-1 w-full rounded border bg-white p-2">
                {[...new Set([selected, ...models])].map(model => <option key={model}>{model}</option>)}
            </select>
        </label>
        <button type="button" onClick={() => void catalog()} className="rounded border px-2 py-1">Consultar modelos disponibles</button>
        <p className="text-xs text-neutral-500">{status}</p>
        <p className="text-xs text-neutral-500">La clave permanece en esta sesión del navegador. Las funciones compatibles usan automáticamente este acceso.</p>
    </div>;
}
