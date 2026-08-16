import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

/** Extrae todas las URLs http(s) y DOIs de referencias explícitamente declaradas. */
export function extractRefUrls(blocks: any[]): string[] {
    if (!Array.isArray(blocks)) return [];
    const urls = new Set<string>();

    const extractUrlsFromText = (text: string): string[] => {
        const urlRegex = /https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi;
        const found: string[] = [];
        let match;
        while ((match = urlRegex.exec(text)) !== null) {
            let candidate = match[0];
            if (candidate.startsWith('(') && candidate.endsWith(')')) {
                candidate = candidate.slice(1, -1);
            }
            if (candidate.includes('(')) {
                candidate = candidate.replace(/[.,;:!?]+$/, '');
            } else {
                candidate = candidate.replace(/[.,;:!?)]+$/, '');
            }
            try { new URL(candidate); } catch { continue; }
            found.push(candidate);
        }
        return found;
    };

    for (const block of blocks) {
        if (isReferenceSemanticBlock(block) && block.text) {
            const text = String(block.text);
            for (const url of extractUrlsFromText(text)) {
                urls.add(url);
            }
            const doiRegex = /\b10\.\d{4,9}\/[^\s<>"{}|\\^`\[\]]+/gi;
            let doiMatch;
            while ((doiMatch = doiRegex.exec(text)) !== null) {
                const doi = doiMatch[0].replace(/[.,;:!?)]+$/, '');
                urls.add(`https://doi.org/${doi}`);
            }
        }
    }
    return [...urls];
}

export function detectClaimMismatch(
    referenceText: string,
    pageTitle: string,
    pageSiteName?: string,
    resolvedDomain?: string,
): string {
    if (!pageTitle && !pageSiteName) return '';

    const refWithoutUrls = referenceText.replace(/https?:\/\/[^\s]+/gi, '');
    const refLower = refWithoutUrls.toLowerCase();

    let domainName = '';
    if (resolvedDomain) {
        domainName = resolvedDomain.replace(/^www\./, '').replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
    }

    const pageTokens = new Set(
        [pageTitle, pageSiteName, domainName]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .split(/[\s\-_.]+/)
            .filter(word => word.length > 3),
    );

    const matches = [...pageTokens].filter(token => refLower.includes(token));

    if (matches.length === 0 && pageTokens.size >= 2) {
        const pageLabel = pageSiteName || domainName || pageTitle.slice(0, 60);
        return `REFERENCE-CONTENT MISMATCH: La pagina web parece ser de "${pageLabel}" pero la referencia podria estar describiendo una fuente distinta. Verifica que la URL corresponda realmente a la fuente citada.`;
    }

    return '';
}

function normalizeTextForMatching(value: string): string {
    const normalized = value.normalize('NFD').toLowerCase();
    let interim = '';

    for (const char of normalized) {
        const code = char.charCodeAt(0);
        if (code >= 0x0300 && code <= 0x036f) continue;

        const isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
        const isWhitespace = char === ' ' || char === '\n' || char === '\t' || char === '\r';
        interim += isAlphaNum || isWhitespace ? char : ' ';
    }

    const compact: string[] = [];
    let previousWasSpace = true;
    for (const char of interim) {
        if (char === ' ') {
            if (!previousWasSpace) compact.push(' ');
            previousWasSpace = true;
        } else {
            compact.push(char);
            previousWasSpace = false;
        }
    }

    return compact.join('').trim();
}

function extractUrlsFromSingleReferenceBlock(block: any): string[] {
    if (!isReferenceSemanticBlock(block)) return [];
    const urls = new Set<string>();
    for (const url of extractRefUrls([block])) urls.add(url);
    const metadataUrl = typeof block?.metadata?.url === 'string' ? block.metadata.url.trim() : '';
    if (metadataUrl) urls.add(metadataUrl);
    return [...urls];
}

function getUrlHostname(url: string): string | null {
    try {
        return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
        return null;
    }
}

function parseAliveVerifiedUrls(verifyContext: string): Set<string> {
    const alive = new Set<string>();
    for (const match of verifyContext.matchAll(/✅\s+(https?:\/\/\S+)\s+→\s+HTTP\s+\d+/g)) {
        alive.add(match[1]!.trim());
    }
    return alive;
}

export function analyzeReferenceUrlDomainChanges(params: {
    originalBlocks: any[];
    finalBlocks: any[];
    verifyContext: string;
    evidenceText: string;
}): { suspicious: boolean; detail: string } {
    const aliveOriginalUrls = parseAliveVerifiedUrls(params.verifyContext);
    const normalizedEvidence = normalizeTextForMatching(params.evidenceText);
    const issues: string[] = [];

    const maxLen = Math.max(params.originalBlocks.length, params.finalBlocks.length);
    for (let i = 0; i < maxLen; i++) {
        const before = params.originalBlocks[i];
        const after = params.finalBlocks[i];
        const beforeUrls = extractUrlsFromSingleReferenceBlock(before);
        const afterUrls = extractUrlsFromSingleReferenceBlock(after);
        if (beforeUrls.length === 0 || afterUrls.length === 0) continue;

        const beforeHosts = new Set(beforeUrls.map(getUrlHostname).filter((value): value is string => Boolean(value)));
        const addedUrls = afterUrls.filter(url => !beforeUrls.includes(url));
        for (const addedUrl of addedUrls) {
            const addedHost = getUrlHostname(addedUrl);
            if (!addedHost) continue;
            if (beforeHosts.has(addedHost)) continue;

            const replacedAliveUrl = beforeUrls.find(url => aliveOriginalUrls.has(url));
            const hostMentionedInEvidence = normalizedEvidence.includes(normalizeTextForMatching(addedHost));
            if (replacedAliveUrl || !hostMentionedInEvidence) {
                issues.push(`[${i}] ${replacedAliveUrl ?? beforeUrls[0]} -> ${addedUrl}`);
            }
        }
    }

    return {
        suspicious: issues.length > 0,
        detail: issues.slice(0, 5).join(' | '),
    };
}

export function shouldBlockPersistentSuspiciousReferenceUrlChangesForTest(
    suspicious: boolean,
    generationAttempt: number,
    maxGenerationAttempts = 2,
): boolean {
    return suspicious && generationAttempt >= maxGenerationAttempts;
}
