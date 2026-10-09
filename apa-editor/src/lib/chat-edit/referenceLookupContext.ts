import { isNoDateValue, NO_DATE_PATTERN } from '@/lib/citationLocale';
import { buildApaFromCrossRef, isGeminiSearchCooldownActive, searchCrossRefByBibliographicQuery } from '@/lib/referenceTools';
import { warn } from '@/lib/logger';
import { buildWebSearchContext, performWebSearch } from '@/lib/searchService';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

function scoreReferenceBlockForLookup(block: any): number {
    const metadata = block?.metadata && typeof block.metadata === 'object' ? block.metadata : {};
    const text = String(block?.text ?? '').trim();
    let score = 0;
    if (!metadata.author) score += 3;
    if (!metadata.year || isNoDateValue(metadata.year)) score += 3;
    if (!metadata.url && !metadata.doi) score += 2;
    if (!metadata.publisher && !metadata.journal) score += 1;
    if (text.length < 160) score += 1;
    if (!new RegExp(`\\(\\d{4}[a-z]?\\)|\\(\\s*${NO_DATE_PATTERN}\\s*\\)`).test(text)) score += 1;
    return score;
}

function selectRelevantReferenceBlocks(_message: string, blocks: any[]): any[] {
    const references = Array.isArray(blocks) ? blocks.filter(isReferenceSemanticBlock) : [];
    // Priorizar solo las referencias con señales de que realmente necesitan lookup externo.
    return references
        .filter(block => scoreReferenceBlockForLookup(block) >= 4)
        .sort((a, b) => scoreReferenceBlockForLookup(b) - scoreReferenceBlockForLookup(a))
        .slice(0, 4);
}

export async function buildPublicReferenceLookupContext(message: string, blocks: any[]): Promise<string> {
    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    // Limit concurrency to 2 to avoid CrossRef 429 rate-limit errors
    const CROSSREF_CONCURRENCY = 2;
    const semaphore = { running: 0 };
    const runWithConcurrencyLimit = async <T>(fn: () => Promise<T>): Promise<T> => {
        while (semaphore.running >= CROSSREF_CONCURRENCY) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        semaphore.running++;
        try {
            return await fn();
        } finally {
            semaphore.running--;
        }
    };

    const lookupResults = await Promise.all(references.map(referenceBlock =>
        runWithConcurrencyLimit(async () => {
            const query = String(referenceBlock.text ?? '').trim();
            if (!query) return null;
            try {
                const match = await searchCrossRefByBibliographicQuery(query);
                if (!match) return null;
                const apa = match.raw ? buildApaFromCrossRef(match.raw) : '';
                return [
                    `Referencia consultada: ${query}`,
                    `Coincidencia encontrada: ${match.title}`,
                    `Autores: ${match.authors || '(sin autor en CrossRef)'}`,
                    `Año: ${match.year}`,
                    `Fuente: ${match.source || 'N/A'}`,
                    `DOI: ${match.doi ?? 'N/A'}`,
                    `URL verificada: ${match.url ?? 'N/A'}`,
                    apa ? `Referencia APA sugerida: ${apa}` : '',
                ].filter(Boolean).join('\n');
            } catch (error) {
                warn('public reference lookup failed:', error);
                return null;
            }
        })
    ));

    const entries = lookupResults.filter((entry): entry is string => Boolean(entry));
    if (entries.length === 0) return '';

    return `\n\nRESULTADOS DE VERIFICACIÓN BIBLIOGRÁFICA PÚBLICA (Crossref):\n${entries.join('\n\n')}\n\nREGLA CRÍTICA: Usa estos DOI o URLs solo si aparecen explícitamente arriba. Si no hay DOI o URL verificada, no la inventes.`;
}

export async function buildReferenceLookupContext(message: string, blocks: any[], apiKey?: string, disableEnrichment: boolean = false): Promise<string> {
    if (!Array.isArray(blocks) || blocks.length === 0) return '';

    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    if (apiKey?.trim() && !isGeminiSearchCooldownActive()) {
        const referenceQueries = references
            .map(referenceBlock => String(referenceBlock.text ?? '').trim())
            .filter(Boolean)
            .slice(0, 4);

        // 120s timeout global para las busquedas de referencias (previene hangs indefinidos en el loop principal)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120_000);

        try {
            const contexts = await Promise.all(referenceQueries.map(async query => {
                try {
                    const { result, mode } = await performWebSearch(query, apiKey);
                    return buildWebSearchContext(result, mode);
                } catch (error) {
                    const message = String((error as any)?.message ?? error ?? 'error');
                    warn(`reference web lookup failed: ${message}`);
                    return '';
                }
            }));

            const joined = contexts.filter(Boolean).join('\n\n');
            if (joined) return joined;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    if (disableEnrichment) return '';
    return buildPublicReferenceLookupContext(message, blocks);
}
