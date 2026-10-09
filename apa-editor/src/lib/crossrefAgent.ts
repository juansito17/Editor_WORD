import { generateHash, getFromCache, setToCache } from './cacheManager';
import { warn } from './logger';
import { buildCrossrefRequest } from './crossrefRequest';

type CrossRefItem = {
    type?: string;
    DOI?: string;
    URL?: string;
    publisher?: string;
    volume?: string;
    issue?: string;
    page?: string;
    title?: string[];
    author?: Array<{ given?: string; family?: string; name?: string }>;
    'container-title'?: string[];
    'published-print'?: { 'date-parts'?: number[][] };
    'published-online'?: { 'date-parts'?: number[][] };
    published?: { 'date-parts'?: number[][] };
};

type ReferenceAuthorInput =
    | string
    | { given?: string; family?: string; name?: string }
    | Array<string | { given?: string; family?: string; name?: string }>;

function normalizeText(value?: string): string {
    return (value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase();
}

function tokenize(value?: string): string[] {
    return normalizeText(value)
        .split(' ')
        .filter(token => token.length > 2);
}

function getPublishedYear(item: CrossRefItem): string | undefined {
    const published = item['published-print'] || item['published-online'] || item.published;
    return published?.['date-parts']?.[0]?.[0]?.toString();
}

function formatReferenceAuthorPart(author: string | { given?: string; family?: string; name?: string }): string {
    if (typeof author === 'string') return author.trim();

    const named = String(author.name ?? '').trim();
    if (named) return named;

    const family = String(author.family ?? '').trim();
    const given = String(author.given ?? '').trim();
    if (family && given) return `${family}, ${given}`;
    return family || given;
}

function normalizeReferenceAuthor(author?: ReferenceAuthorInput): string | undefined {
    if (!author) return undefined;
    if (typeof author === 'string') return author.trim() || undefined;

    if (Array.isArray(author)) {
        const parts = author
            .map(item => formatReferenceAuthorPart(item))
            .filter(Boolean);
        return parts.length > 0 ? parts.join(', ') : undefined;
    }

    const formatted = formatReferenceAuthorPart(author);
    return formatted || undefined;
}

function getPrimaryAuthorCue(author?: ReferenceAuthorInput): string | undefined {
    const normalized = normalizeReferenceAuthor(author);
    if (!normalized) return undefined;
    return normalized.split(',')[0]?.trim() || undefined;
}

function getReferenceAuthorCues(author?: ReferenceAuthorInput): string[] {
    const normalizedAuthor = normalizeReferenceAuthor(author);
    if (!normalizedAuthor?.trim()) return [];

    const canonicalAuthor = normalizedAuthor.replace(/\s*&\s*/g, ', ').trim();
    const firstSegment = canonicalAuthor.split(',')[0]?.trim() ?? '';
    const cues = [canonicalAuthor, firstSegment].filter(Boolean);

    return [...new Set(cues.map(normalizeText).filter(Boolean))];
}

function getCrossRefAuthorCues(item: CrossRefItem): string[] {
    const authorCues = (item.author ?? [])
        .flatMap(author => [author.family, author.name, [author.given, author.family].filter(Boolean).join(' ')])
        .map(normalizeText)
        .filter(Boolean);

    if (item.publisher) {
        authorCues.push(normalizeText(item.publisher));
    }

    return [...new Set(authorCues)];
}

function getJaccardScore(left: string[], right: string[]): number {
    if (left.length === 0 || right.length === 0) return 0;

    const leftSet = new Set(left);
    const rightSet = new Set(right);
    const intersection = [...leftSet].filter(token => rightSet.has(token)).length;
    const union = new Set([...leftSet, ...rightSet]).size;

    return union === 0 ? 0 : intersection / union;
}

function getTitleScore(title: string, item: CrossRefItem): number {
    const candidateTitle = item.title?.[0] ?? '';
    const normalizedTitle = normalizeText(title);
    const normalizedCandidate = normalizeText(candidateTitle);

    if (!normalizedTitle || !normalizedCandidate) return 0;
    if (normalizedTitle === normalizedCandidate) return 1;
    if (normalizedCandidate.includes(normalizedTitle) || normalizedTitle.includes(normalizedCandidate)) {
        return 0.92;
    }

    return getJaccardScore(tokenize(normalizedTitle), tokenize(normalizedCandidate));
}

function getAuthorScore(author: ReferenceAuthorInput | undefined, item: CrossRefItem): number {
    const referenceCues = getReferenceAuthorCues(author);
    if (referenceCues.length === 0) return 0.5;

    const candidateCues = getCrossRefAuthorCues(item);
    if (candidateCues.length === 0) return 0;

    let best = 0;
    for (const referenceCue of referenceCues) {
        for (const candidateCue of candidateCues) {
            if (candidateCue === referenceCue) return 1;
            if (candidateCue.includes(referenceCue) || referenceCue.includes(candidateCue)) {
                best = Math.max(best, 0.95);
                continue;
            }
            best = Math.max(best, getJaccardScore(tokenize(referenceCue), tokenize(candidateCue)));
        }
    }

    return best;
}

function shouldAttemptCrossRefLookup(referenceData: any): boolean {
    // A model-selected semantic type must not determine whether the lookup
    // tool is available. CrossRef is evidence for any titled work; the model
    // later decides how, or whether, to map that evidence to a Word type.
    return Boolean(referenceData?.doi || referenceData?.title);
}

function selectBestMatch(referenceData: any, items: CrossRefItem[]): CrossRefItem | null {
    const desiredYear = referenceData.year && referenceData.year !== 'n.d.' ? String(referenceData.year) : '';

    let best: { item: CrossRefItem; score: number; titleScore: number; authorScore: number; yearMatches: boolean } | null = null;

    for (const item of items) {
        const titleScore = getTitleScore(referenceData.title, item);
        const authorScore = getAuthorScore(referenceData.author, item);
        const itemYear = getPublishedYear(item) ?? '';
        const yearMatches = !desiredYear || desiredYear === itemYear;
        const yearScore = !desiredYear ? 0.5 : yearMatches ? 1 : 0;
        const score = titleScore * 0.7 + authorScore * 0.2 + yearScore * 0.1;

        if (!best || score > best.score) {
            best = { item, score, titleScore, authorScore, yearMatches };
        }
    }

    if (!best) return null;
    if (best.titleScore < 0.72) return null;
    if (referenceData.author && best.authorScore < 0.55) return null;
    if (desiredYear && !best.yearMatches && best.titleScore < 0.95) return null;
    if (best.score < 0.74) return null;

    return best.item;
}

function normalizeDoi(value?: string): string {
    return (value ?? '').trim().replace(/^https?:\/\/doi\.org\//i, '').toLocaleLowerCase();
}

function shouldUsePersistentCache(): boolean {
    return process.env.VITEST !== 'true';
}

export async function enrichReference(referenceData: any): Promise<any> {
    const enriched = { ...referenceData };

    // We need at least a title to search
    if (!enriched.title) {
        return enriched;
    }

    if (!shouldAttemptCrossRefLookup(enriched)) {
        return enriched;
    }

    const cacheKey = generateHash(
        JSON.stringify({
            type: enriched.type,
            author: enriched.author,
            title: enriched.title,
            year: enriched.year,
            doi: normalizeDoi(enriched.doi),
        }),
        'crossref-enrichment-v3'
    );
    if (shouldUsePersistentCache()) {
        const cached = await getFromCache(cacheKey) as Record<string, unknown> | null;
        if (cached) {
            return { ...cached };
        }
    }

    try {
        let queryUrl = '';
        const normalizedExistingDoi = normalizeDoi(enriched.doi);

        if (normalizedExistingDoi) {
            queryUrl = `https://api.crossref.org/works/${encodeURIComponent(normalizedExistingDoi)}`;
        } else {
            queryUrl = `https://api.crossref.org/works?query.title=${encodeURIComponent(enriched.title)}&rows=5`;

            const firstAuthor = getPrimaryAuthorCue(enriched.author);
            if (firstAuthor) {
                queryUrl += `&query.author=${encodeURIComponent(firstAuthor)}`;
            }
        }

        const request = buildCrossrefRequest(queryUrl);
        const response = await fetch(request.url, {
            method: 'GET',
            headers: request.headers,
            // Timeout to prevent hanging the API route
            signal: AbortSignal.timeout(4000)
        });

        if (!response.ok) {
            warn(`CrossRef API returned ${response.status}`);
            if (shouldUsePersistentCache()) {
                void setToCache(cacheKey, enriched);
            }
            return enriched; // Fallback to original
        }

        const data = await response.json();

        const items: CrossRefItem[] = Array.isArray(data.message?.items)
            ? data.message.items
            : data.message
                ? [data.message]
                : [];

        const bestMatch = normalizedExistingDoi
            ? items[0]
            : selectBestMatch(enriched, items);

        if (bestMatch) {
            const hasExactDoiMatch = Boolean(normalizedExistingDoi && normalizeDoi(bestMatch.DOI) === normalizedExistingDoi);

            // CrossRef's raw work type is useful evidence, but it is not a
            // decision about the block's semantic type or Word SourceType.
            // Preserve it separately so the model can evaluate it alongside
            // the full source without silently changing `metadata.type`.
            if (bestMatch.type && !enriched.crossrefType) {
                enriched.crossrefType = bestMatch.type;
            }

            if (bestMatch.DOI && (!enriched.doi || hasExactDoiMatch)) {
                enriched.doi = bestMatch.DOI;
                enriched.url = `https://doi.org/${bestMatch.DOI}`;
            } else if (!enriched.url && bestMatch.URL) {
                enriched.url = bestMatch.URL;
            }

            if (bestMatch.publisher && (!enriched.publisher || hasExactDoiMatch)) {
                enriched.publisher = bestMatch.publisher;
            }

            const publishedYear = getPublishedYear(bestMatch);
            if (publishedYear && (!enriched.year || enriched.year === 'n.d.' || hasExactDoiMatch)) {
                enriched.year = publishedYear;
            }

            if (bestMatch['container-title'] && bestMatch['container-title'].length > 0) {
                if (!enriched.crossrefContainerTitle) {
                    enriched.crossrefContainerTitle = bestMatch['container-title'][0];
                }
                if (['ArticleInAPeriodical', 'JournalArticle'].includes(enriched.type)) {
                    enriched.journal = enriched.journal || bestMatch['container-title'][0];
                }
            }

            if (bestMatch.volume && !enriched.volume) {
                enriched.volume = bestMatch.volume;
            }

            if (bestMatch.issue && !enriched.issue) {
                enriched.issue = bestMatch.issue;
            }

            if (bestMatch.page && !enriched.pages) {
                enriched.pages = bestMatch.page;
            }
        }

    } catch (e) {
        warn("CrossRef enrichment failed for:", enriched.title, e);
    }

    if (shouldUsePersistentCache()) {
        void setToCache(cacheKey, enriched);
    }

    return enriched;
}
