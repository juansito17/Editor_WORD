'use client';
import { useState } from 'react';
export function ServiceCredentials({ provider }: { provider: string }) {
    const [backend, setBackend] = useState(() => typeof window !== 'undefined' ? sessionStorage.getItem('apa-explicit-search-backend') || 'gemini-cli' : 'gemini-cli');
    const [searchKey, setSearchKey] = useState(() => typeof window !== 'undefined' ? sessionStorage.getItem(`apa-search-${backend}-key`) || '' : '');
    const [embeddingKey, setEmbeddingKey] = useState(() => typeof window !== 'undefined' ? sessionStorage.getItem('apa-embeddings-key') || '' : '');
    const [native, setNative] = useState(() => typeof window !== 'undefined' && sessionStorage.getItem('apa-gemini-api-native-search') === 'true');
    return <details className="mb-2 rounded border border-slate-200 p-2 text-xs"><summary className="cursor-pointer">Búsqueda y embeddings</summary><div className="mt-2 grid gap-2">
        <label>Servicio de búsqueda gestionada<select aria-label="Servicio de búsqueda" value={backend} className="mt-1 w-full rounded border bg-white p-1" onChange={event => { setBackend(event.target.value); sessionStorage.setItem('apa-explicit-search-backend', event.target.value); setSearchKey(sessionStorage.getItem(`apa-search-${event.target.value}-key`) || ''); }}>{['gemini-cli', 'gemini-api', 'zai', 'serper', 'brave', 'crossref'].map(id => <option key={id} value={id}>{id === 'crossref' ? 'Crossref (bibliografía)' : id}</option>)}</select></label>
        {!['gemini-cli', 'crossref'].includes(backend) && <label>Clave de búsqueda de {backend}<input aria-label="Clave de búsqueda" type="password" autoComplete="off" value={searchKey} className="mt-1 w-full rounded border p-1" onChange={event => { setSearchKey(event.target.value); sessionStorage.setItem(`apa-search-${backend}-key`, event.target.value); }} /></label>}
        <label>Clave de embeddings de Gemini<input aria-label="Clave de embeddings" type="password" autoComplete="off" value={embeddingKey} className="mt-1 w-full rounded border p-1" onChange={event => { setEmbeddingKey(event.target.value); sessionStorage.setItem('apa-embeddings-key', event.target.value); }} /></label>
        {provider === 'gemini-api' && <label className="flex gap-2"><input type="checkbox" checked={native} onChange={event => { setNative(event.target.checked); sessionStorage.setItem('apa-gemini-api-native-search', String(event.target.checked)); }} />Búsqueda nativa de Gemini 3 mediante Interactions</label>}
        <p className="text-neutral-500">Las claves son independientes de chat y generación. No se cambia de servicio automáticamente. Las claves vacías permiten usar las variables de entorno específicas.</p>
    </div></details>;
}
