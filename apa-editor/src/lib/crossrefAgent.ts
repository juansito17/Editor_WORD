export async function enrichReference(referenceData: any): Promise<any> {
    const enriched = { ...referenceData };

    // We need at least a title to search
    if (!enriched.title) {
        return enriched;
    }

    try {
        // Build the CrossRef API query
        // Crossref recommends adding mailto for polite pool, but we'll use a generic one for this demo
        let queryUrl = `https://api.crossref.org/works?query.title=${encodeURIComponent(enriched.title)}&rows=1&mailto=openclaw.apa@example.com`;

        if (enriched.author) {
            // Take just the first author's last name for better fuzzy matching
            const firstAuthor = enriched.author.split(',')[0].trim();
            queryUrl += `&query.author=${encodeURIComponent(firstAuthor)}`;
        }

        const response = await fetch(queryUrl, {
            method: 'GET',
            headers: {
                'User-Agent': 'APAEditorApp/1.0 (mailto:openclaw.apa@example.com)'
            },
            // Timeout to prevent hanging the API route
            signal: AbortSignal.timeout(4000)
        });

        if (!response.ok) {
            console.warn(`CrossRef API returned ${response.status}`);
            return enriched; // Fallback to original
        }

        const data = await response.json();

        // Ensure we got items back
        if (data.message && data.message.items && data.message.items.length > 0) {
            const bestMatch = data.message.items[0];

            // Enrich DOI if we didn't have one or if crossed has the official one
            if (bestMatch.DOI) {
                enriched.url = `https://doi.org/${bestMatch.DOI}`;
            }

            // Enrich Publisher
            if (bestMatch.publisher) {
                enriched.publisher = bestMatch.publisher;
            }

            // Enrich Year based on published-print or published-online
            const published = bestMatch['published-print'] || bestMatch['published-online'] || bestMatch['published'];
            if (published && published['date-parts'] && published['date-parts'][0]) {
                enriched.year = published['date-parts'][0][0].toString();
            }

            // If it's a journal article, try to get the container-title (Magazine/Journal Name)
            if (bestMatch['container-title'] && bestMatch['container-title'].length > 0) {
                // We map this temporarily inside publisher or city if standard APA requires the Journal name
                // For 'ArticleInAPeriodical' or 'JournalArticle', publisher holds the journal name in our current simplified Word XML mapper.
                if (['ArticleInAPeriodical', 'JournalArticle'].includes(enriched.type)) {
                    enriched.publisher = bestMatch['container-title'][0];
                }
            }
        }

    } catch (e) {
        console.warn("CrossRef enrichment failed for:", enriched.title, e);
        // Silently fail and return original data so we don't break the formatting process
    }

    return enriched;
}
