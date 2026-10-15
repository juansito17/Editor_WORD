'use client';
import { useState } from 'react';
import { isSearchEngineAvailable, SEARCH_ENGINES, type SearchEngine } from '@/lib/media/searchEngine';

export function SearchSettings({ engine, onChange }: { engine: SearchEngine; onChange: (engine: SearchEngine) => void }) {
    const [searchKey, setSearchKey] = useState(() => typeof window === 'undefined' ? '' : sessionStorage.getItem(`apa-search-${engine}-key`) || '');
    const needsKey = ['gemini-api', 'zai', 'serper', 'brave'].includes(engine);
    return <div className="mt-3 flex flex-col gap-1.5">
        <label htmlFor="search-engine" className="text-sm font-medium text-neutral-700">Motor de búsqueda</label>
        <select id="search-engine" value={engine} className="w-full rounded-lg border border-neutral-200 bg-white p-2 text-sm" onChange={event => {
            const selected = event.target.value as SearchEngine;
            localStorage.setItem('apa-web-search-backend', selected);
            onChange(selected);
        }}>
            {SEARCH_ENGINES.filter(option => isSearchEngineAvailable(option.id)).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
        <p className="text-xs text-neutral-500">{engine === 'auto'
            ? 'Usa la búsqueda disponible en el proveedor seleccionado.'
            : engine === 'crossref' ? 'Busca publicaciones y referencias bibliográficas.' : 'La búsqueda usará este motor; el chat conserva su proveedor seleccionado.'}</p>
        {needsKey && <>
            <label htmlFor="search-service-key" className="mt-1 text-sm font-medium text-neutral-700">Clave de búsqueda de {SEARCH_ENGINES.find(option => option.id === engine)?.label}</label>
            <input id="search-service-key" type="password" autoComplete="off" value={searchKey} placeholder="Clave propia del servicio" className="w-full rounded-lg border border-neutral-200 p-2 text-sm" onChange={event => {
                setSearchKey(event.target.value);
                sessionStorage.setItem(`apa-search-${engine}-key`, event.target.value);
            }} />
            <p className="text-xs text-neutral-500">Puede dejarse vacía si está configurada en el servidor. Se conserva durante esta sesión.</p>
        </>}
    </div>;
}
