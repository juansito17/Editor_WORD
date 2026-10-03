/**
 * Cache de embeddings en memoria — gemini-embedding-2
 *
 * Modelo multimodal estable de Gemini Embeddings (abril 2026).
 * Dimensión de salida: 3072 (máxima calidad recomendada por Google).
 * Input token limit: 8 192 tokens.
 * Referencia: https://ai.google.dev/gemini-api/docs/models/gemini-embedding-2
 *
 * Los vectores se indexan por sha256(texto) para evitar re-embeddear
 * bloques que no cambiaron entre llamadas.
 *
 * Task types (igual que openclaw):
 *   - RETRIEVAL_DOCUMENT → para indexar bloques del documento
 *   - RETRIEVAL_QUERY    → para la consulta del usuario
 */

const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';
const EMBEDDING_DIMENSIONS = 3072;
const GEMINI_EMBED_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_CACHE_ENTRIES = 2000;

/** In-memory cache: hash(text) → vector */
const vectorCache = new Map<string, number[]>();

async function hashText(text: string): Promise<string> {
    const data = new TextEncoder().encode(text);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 20);
}

export function cosineSimilarity(a: number[], b: number[]): number {
    if (!a.length || !b.length || a.length !== b.length) return 0;
    let dot = 0, magA = 0, magB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    return denom < 1e-10 ? 0 : dot / denom;
}

async function geminiEmbedBatch(
    texts: string[],
    apiKey: string,
    taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
): Promise<number[][]> {
    const modelPath = `models/${GEMINI_EMBEDDING_MODEL}`;
    const url = `${GEMINI_EMBED_BASE}/${modelPath}:batchEmbedContents`;
    const requests = texts.map(text => ({
        model: modelPath,
        content: { parts: [{ text: taskType === 'RETRIEVAL_QUERY'
            ? `task: search result | query: ${text}`
            : `title: none | text: ${text}` }] },
        outputDimensionality: EMBEDDING_DIMENSIONS,
    }));
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({ requests }),
        signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini embeddings: ${res.status} ${errText.slice(0, 300)}`);
    }
    const data = await res.json() as { embeddings?: Array<{ values?: number[] }> };
    return texts.map((_, i) => {
        const values = data.embeddings?.[i]?.values;
        if (!values?.length || values.some(value => !Number.isFinite(value))) {
            throw new Error('Gemini embeddings: respuesta incompleta o vector inválido.');
        }
        return values;
    });
}

/**
 * Embeddea un array de textos usando caché en memoria.
 * Solo hace llamadas a la API para textos no cacheados.
 */
export async function embedWithCache(
    texts: string[],
    apiKey: string,
    taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY' = 'RETRIEVAL_DOCUMENT',
): Promise<number[][]> {
    const account = await hashText(apiKey);
    const keys = await Promise.all(texts.map(text => hashText(`${account}:${GEMINI_EMBED_BASE}:${GEMINI_EMBEDDING_MODEL}:${taskType}:${text}`)));
    const toFetch: { idx: number; text: string }[] = [];
    const result: (number[] | null)[] = texts.map((_, i) => {
        const cached = vectorCache.get(keys[i]);
        if (cached) return cached;
        toFetch.push({ idx: i, text: texts[i] });
        return null;
    });

    if (toFetch.length > 0) {
        const vecs = await geminiEmbedBatch(toFetch.map(f => f.text), apiKey, taskType);
        for (let i = 0; i < toFetch.length; i++) {
            const vec = vecs[i];
            if (vec.length > 0) {
                // Evict entry más antigua si se llega al límite
                if (vectorCache.size >= MAX_CACHE_ENTRIES) {
                    const oldestKey = vectorCache.keys().next().value;
                    if (oldestKey !== undefined) vectorCache.delete(oldestKey);
                }
                vectorCache.set(keys[toFetch[i].idx], vec);
            }
            result[toFetch[i].idx] = vec;
        }
    }

    return result.map(v => v ?? []);
}

/**
 * Devuelve los índices (en orden original) de los `topK` candidatos
 * más similares semánticamente a la query.
 */
export async function topKByRelevance(params: {
    query: string;
    candidates: string[];
    topK: number;
    apiKey: string;
}): Promise<number[]> {
    const { query, candidates, topK, apiKey } = params;
    if (candidates.length <= topK) return candidates.map((_, i) => i);

    const [queryVecs, docVecs] = await Promise.all([
        embedWithCache([query], apiKey, 'RETRIEVAL_QUERY'),
        embedWithCache(candidates, apiKey, 'RETRIEVAL_DOCUMENT'),
    ]);

    const qVec = queryVecs[0];
    if (!qVec || qVec.length === 0) {
        return candidates.map((_, i) => i).slice(0, topK);
    }

    const scored = candidates.map((_, i) => ({ i, score: cosineSimilarity(qVec, docVecs[i]) }));
    return scored
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(s => s.i)
        .sort((a, b) => a - b); // restaurar orden original
}
