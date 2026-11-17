/**
 * Research memory for the agent loop.
 *
 * Models forget what they already searched, above all with hosted searches
 * whose queries never come back as tool results, and keep re-running variants
 * of the same query. The ledger records every search and read, groups similar
 * queries by topic, and between turns gives the model a short memo: what it
 * already searched and read, which topics are exhausted, and when to apply
 * what it has before researching more.
 */

import { segmentWords, UNSPACED_SCRIPT_RE } from '@/lib/textSegmentation';

/** Searches on one topic before the memo calls it exhausted. */
export const EXHAUSTED_TOPIC_SEARCHES = 3;
/** Research actions without an edit before the memo asks to apply findings. */
export const RESEARCH_WITHOUT_EDIT_NUDGE = 8;
/** Opening of every memo; a newer memo makes the older ones redundant. */
export const RESEARCH_MEMO_HEADER = '[Sistema] MEMORIA DE INVESTIGACIÓN';
const MEMO_MAX_QUERIES = 12;
const MEMO_MAX_SOURCES = 10;
const MEMO_MAX_PROJECT_FILES = 40;
const MEMO_MAX_PROJECT_SEARCHES = 12;

type Topic = { label: string; queries: string[]; tokens: Set<string>; identifiers: Set<string> };
type Source = { url: string; parts: Set<number>; totalParts?: number };

/**
 * Words of a query in any script. Search operators are dropped; there is no
 * stopword list, so no language gets special treatment.
 */
function tokenize(query: string): string[] {
    const withoutOperators = query
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/(^|\s)(site|filetype|intitle|inurl):\S+/g, ' ');
    return segmentWords(withoutOperators, { keepHyphens: true })
        .map(token => token.replace(/^-+|-+$/g, ''))
        // One letter of an alphabet says nothing; one ideograph can be a whole word.
        .filter(token => token.length > 1 || UNSPACED_SCRIPT_RE.test(token));
}

/** Codes such as "lsc-54" or "lsc70": a shared one means the same thing is being looked for. */
function isIdentifier(token: string): boolean {
    return /\p{L}/u.test(token) && /\p{N}/u.test(token);
}

function jaccard(a: Set<string>, b: Set<string>): number {
    let shared = 0;
    for (const token of a) if (b.has(token)) shared++;
    const union = a.size + b.size - shared;
    return union ? shared / union : 0;
}

function normalizeUrl(url: string): string {
    try {
        const parsed = new URL(url);
        parsed.hash = '';
        return parsed.toString().replace(/\/$/, '');
    } catch {
        return url.trim();
    }
}

export function createResearchLedger() {
    const topics: Topic[] = [];
    const sources = new Map<string, Source>();
    const unreadable = new Set<string>();
    // Files of an attached project already read, with the line ranges seen.
    const projectFiles = new Map<string, { ranges: string[]; total?: number }>();
    const projectSearches: string[] = [];
    let researchActions = 0;
    let researchSinceEdit = 0;
    let changedSinceMemo = false;
    let lastMemo = '';

    const recordSearch = (query: string) => {
        const trimmed = query.trim();
        if (!trimmed) return;
        const tokens = new Set(tokenize(trimmed));
        if (tokens.size === 0) return;
        const identifiers = new Set([...tokens].filter(isIdentifier));
        const topic = topics.find(candidate =>
            [...identifiers].some(id => candidate.identifiers.has(id)) || jaccard(tokens, candidate.tokens) >= 0.5);
        if (topic) {
            topic.queries.push(trimmed);
            for (const token of tokens) topic.tokens.add(token);
            for (const id of identifiers) topic.identifiers.add(id);
        } else {
            topics.push({ label: trimmed, queries: [trimmed], tokens, identifiers });
        }
        researchActions++;
        researchSinceEdit++;
        changedSinceMemo = true;
    };

    const recordRead = (url: string, part = 1, totalParts?: number) => {
        if (!url.trim()) return;
        const key = normalizeUrl(url);
        const source = sources.get(key) ?? { url: key, parts: new Set<number>() };
        source.parts.add(part);
        if (totalParts) source.totalParts = totalParts;
        sources.set(key, source);
        researchActions++;
        researchSinceEdit++;
        changedSinceMemo = true;
    };

    return {
        recordSearch,
        recordRead,

        /** Feeds a function tool call and its result into the ledger. */
        recordToolCall(name: string, args: Record<string, unknown>, result: string, failed: boolean) {
            if (name === 'web_search' && typeof args.query === 'string') recordSearch(args.query);
            if (name === 'web_fetch' && typeof args.url === 'string' && failed) {
                unreadable.add(normalizeUrl(args.url));
                researchActions++;
                researchSinceEdit++;
                changedSinceMemo = true;
            }
            if (name === 'web_fetch' && typeof args.url === 'string' && !failed) {
                const total = result.match(/\(parte \d+ de (\d+)/);
                recordRead(args.url, Math.max(1, Number(args.part) || 1), total ? Number(total[1]) : undefined);
            }
            // Reading a project is the work itself, so it does not count toward the edit nudge.
            if (name === 'project_read_file' && !failed && typeof args.path === 'string') {
                const shown = result.match(/l[ií]neas (\d+)-(\d+) de (\d+)/);
                const path = result.split('\n', 1)[0].replace(/ \(texto extraído del [^)]+\)$/, '').trim() || args.path;
                const file = projectFiles.get(path) ?? { ranges: [] };
                if (shown) {
                    const range = `${shown[1]}-${shown[2]}`;
                    if (!file.ranges.includes(range)) file.ranges.push(range);
                    file.total = Number(shown[3]);
                }
                projectFiles.delete(path);
                projectFiles.set(path, file);
                changedSinceMemo = true;
            }
            if (name === 'project_search' && !failed && typeof args.query === 'string' && args.query.trim()) {
                const label = `${args.query.trim()}${typeof args.pattern === 'string' && args.pattern ? ` en ${args.pattern}` : ''}`;
                if (!projectSearches.includes(label)) projectSearches.push(label);
                changedSinceMemo = true;
            }
            if (name === 'edit_document' && !failed) {
                researchSinceEdit = 0;
                changedSinceMemo = true;
            }
        },

        /** Feeds a hosted (Codex) web search action into the ledger. */
        recordNativeAction(action: { type: string; query?: string; url?: string }) {
            if (action.type === 'open_page' && action.url) recordRead(action.url);
            else if (action.type === 'search' && action.query) {
                for (const query of action.query.split(' | ')) recordSearch(query);
            }
        },

        /** Memo for the next turn, or '' when nothing changed or there is too little to remember. */
        takeMemo(): string {
            if (!changedSinceMemo) return '';
            changedSinceMemo = false;
            const searchCount = topics.reduce((sum, topic) => sum + topic.queries.length, 0);
            if (researchActions + projectFiles.size + projectSearches.length < 3) return '';

            const exhausted = topics.filter(topic => topic.queries.length >= EXHAUSTED_TOPIC_SEARCHES);
            const recentTopics = topics.slice(-MEMO_MAX_QUERIES);
            const recentSources = [...sources.values()].slice(-MEMO_MAX_SOURCES);
            const lines = [
                `${RESEARCH_MEMO_HEADER} de esta tarea. No repitas lo que ya hiciste.`,
                searchCount ? `Búsquedas hechas (${searchCount}), por tema:` : '',
                ...recentTopics.map(topic => `- "${topic.label}"${topic.queries.length > 1 ? ` (${topic.queries.length} búsquedas)` : ''}`),
                topics.length > recentTopics.length ? `- … y ${topics.length - recentTopics.length} temas anteriores` : '',
                recentSources.length ? 'Fuentes ya leídas:' : '',
                ...recentSources.map(source => {
                    const read = [...source.parts].sort((a, b) => a - b).join(', ');
                    const pending = source.totalParts && source.parts.size < source.totalParts ? ` de ${source.totalParts}; puedes leer las que falten si las necesitas` : '';
                    return `- ${source.url} (partes ${read}${pending})`;
                }),
                unreadable.size
                    ? `URLs que no se pudieron leer (no las reintentes): ${[...unreadable].slice(-MEMO_MAX_SOURCES).join(', ')}.`
                    : '',
                exhausted.length
                    ? `TEMAS AGOTADOS: ${exhausted.map(topic => `"${topic.label}"`).join(', ')}. No los busques otra vez con variantes: usa lo que ya encontraste o leíste; si el dato no apareció, déjalo como pendiente y sigue con las demás fuentes.`
                    : '',
                researchSinceEdit >= RESEARCH_WITHOUT_EDIT_NUDGE
                    ? `Llevas ${researchSinceEdit} búsquedas o lecturas sin editar. Si la tarea pide cambiar el documento, aplica ya con edit_document lo que tienes y luego continúa con lo que falte.`
                    : '',
                projectFiles.size ? `Archivos del proyecto ya leídos (${projectFiles.size}); no los releas salvo que necesites otras líneas:` : '',
                ...[...projectFiles].slice(-MEMO_MAX_PROJECT_FILES).map(([path, file]) =>
                    `- ${path}${file.ranges.length ? ` (líneas ${file.ranges.join(', ')}${file.total ? ` de ${file.total}` : ''})` : ''}`),
                projectFiles.size > MEMO_MAX_PROJECT_FILES ? `- … y ${projectFiles.size - MEMO_MAX_PROJECT_FILES} archivos leídos antes` : '',
                projectSearches.length ? `Búsquedas en el proyecto ya hechas: ${projectSearches.slice(-MEMO_MAX_PROJECT_SEARCHES).map(query => `"${query}"`).join(', ')}.` : '',
                'Sigue con lo que aún no has investigado.',
            ].filter(Boolean);
            const memo = lines.join('\n');
            if (memo === lastMemo) return '';
            lastMemo = memo;
            return memo;
        },
    };
}

export type ResearchLedger = ReturnType<typeof createResearchLedger>;
