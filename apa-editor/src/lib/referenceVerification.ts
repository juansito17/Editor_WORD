/**
 * referenceVerification.ts — Verificación en internet de la lista de referencias.
 *
 * Paso 1 — fuentes bibliográficas, sin depender del modelo:
 *   - Con DOI: se resuelve en CrossRef (o se confirma su registro en doi.org)
 *     y se compara la obra encontrada con lo que dice la referencia.
 *   - Sin DOI: búsqueda bibliográfica en CrossRef; si no aparece y tiene
 *     enlace, se comprueba que el enlace responda.
 * Paso 2 — búsqueda web de la app, solo para lo que el paso 1 no resolvió
 *   (libros, normas, documentos institucionales…): el motor configurado o la
 *   búsqueda nativa del modelo, y el modelo decide si los resultados son la obra.
 * Los resultados se convierten en hallazgos del análisis inteligente.
 */
import { jsonrepair } from 'jsonrepair';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import type { AnalysisFinding, AnalysisSeverity } from '@/lib/documentAnalysis';
import type { CrossRefSearchHit, CrossRefWork } from '@/lib/referenceTools';

export type ReferenceCheckStatus =
    | 'verified'        // la obra existe y coincide con la referencia
    | 'mismatch'        // la obra existe pero hay datos que no coinciden
    | 'doi_not_found'   // el DOI no está registrado en ninguna agencia
    | 'broken_link'     // el enlace no responde
    | 'not_found'       // no se localizó en CrossRef y no hay enlace que la respalde
    | 'unverifiable';   // no se pudo consultar (red, límite de peticiones…)

export interface ReferenceCheck {
    index: number;
    status: ReferenceCheckStatus;
    /** Explicación breve en español de lo comprobado. */
    detail: string;
    /** Problemas puntuales detectados en una referencia que sí existe. */
    issues: ReferenceIssue[];
    match?: { title: string; year: string; doi?: string; url?: string };
    /** Resultado de la búsqueda web del paso 2, si se hizo. */
    web?: WebReferenceEvidence;
}

export type WebVerdict = 'found' | 'not_found' | 'uncertain';

export interface WebReferenceEvidence {
    verdict: WebVerdict;
    /** Página donde se encontró la obra (solo con verdict "found"). */
    url?: string;
    note?: string;
}

export type ReferenceIssue =
    | { kind: 'doi_other_work'; doi: string; foundTitle: string }
    | { kind: 'year'; expected: string[] }
    | { kind: 'missing_doi'; doi: string };

export interface ReferenceVerificationSummary {
    checked: number;
    verified: number;
    withIssues: number;
    notFound: number;
    brokenLinks: number;
    unverifiable: number;
    /** Referencias que no se revisaron por el límite por análisis. */
    skipped: number;
    /** Referencias que pasaron al paso 2 (búsqueda web). */
    webChecked?: number;
    /** Cómo se hizo el paso 2: motor de búsqueda de la app, búsqueda nativa del modelo, o no disponible. */
    webSearch?: 'engine' | 'model' | 'unavailable';
}

export interface ReferenceVerificationResult {
    checks: ReferenceCheck[];
    summary: ReferenceVerificationSummary;
}

export interface ReferenceVerificationDeps {
    /** Obra de CrossRef para un DOI; lanza un error que contiene "404" si CrossRef no la conoce. */
    resolveDoi: (doi: string) => Promise<{ raw?: CrossRefWork }>;
    /** Registro del DOI en doi.org: true/false, o null si no se pudo consultar. */
    isDoiRegistered: (doi: string) => Promise<boolean | null>;
    /** Búsqueda bibliográfica: [] sin coincidencias, null si no se pudo consultar. */
    searchBibliographic: (query: string) => Promise<CrossRefSearchHit[] | null>;
    /** Estado de los enlaces. */
    checkUrls: (urls: string[]) => Promise<Array<{ url: string; alive: boolean; uncertain?: boolean }>>;
}

export const MAX_VERIFIED_REFERENCES = 40;
// CrossRef's public pool allows a single request at a time and answers 429 to anything more;
// with a contact email (CROSSREF_CONTACT_EMAIL) the polite pool allows three.
const bibliographicConcurrency = (): number => (process.env.CROSSREF_CONTACT_EMAIL?.trim() ? 3 : 1);
const WEB_CONCURRENCY = 2;
const RETRY_DELAY_MS = 1500;

/** HTTP status in a resolveDoi error ("CrossRef 404 para DOI …"); the DOI itself may contain digits. */
const crossRefStatus = (message: string): number | null => {
    const match = message.match(/^CrossRef (\d{3})\b/);
    return match ? Number(match[1]) : null;
};

const isTransientError = (message: string): boolean => {
    const status = crossRefStatus(message);
    return status !== null ? status === 429 || status >= 500 : /fetch failed|timeout|aborted|ECONNRESET|socket hang up/i.test(message);
};

const normalize = (value: string): string => value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const significantTokens = (value: string): string[] =>
    [...new Set(normalize(value).split(' ').filter(token => token.length >= 4))];

/** Proporción de las palabras significativas del título hallado que aparecen en la referencia. */
export function titleCoverage(referenceText: string, title: string): { coverage: number; tokens: number } {
    const tokens = significantTokens(title);
    if (tokens.length === 0) return { coverage: 0, tokens: 0 };
    const haystack = ` ${normalize(referenceText)} `;
    const found = tokens.filter(token => haystack.includes(` ${token} `)).length;
    return { coverage: found / tokens.length, tokens: tokens.length };
}

function authorsMatch(referenceText: string, work: CrossRefWork): boolean {
    const families = (work.author ?? [])
        .map(author => normalize(author.family ?? author.name ?? ''))
        .filter(family => family.length >= 3);
    if (families.length === 0) return true;
    const haystack = ` ${normalize(referenceText)} `;
    return families.some(family => haystack.includes(` ${family.split(' ').pop()} `) || haystack.includes(` ${family} `));
}

/** Años que CrossRef asocia a la obra (impresa, en línea, emitida). */
function workYears(work: CrossRefWork): string[] {
    const parts = [work.issued, work.published, work['published-print'], work['published-online']]
        .map(date => date?.['date-parts']?.[0]?.[0])
        .filter((year): year is number => typeof year === 'number' && year > 0);
    return [...new Set(parts.map(String))];
}

function referenceYears(text: string): string[] {
    // Sin las URL ni el DOI, que a menudo contienen años o números de cuatro cifras.
    const clean = text.replace(/https?:\/\/\S+/gi, ' ').replace(/\b10\.\d{4,}\/\S+/g, ' ');
    return [...new Set(clean.match(/\b(1[5-9]\d{2}|20\d{2}|2100)\b/g) ?? [])];
}

const hasUndatedMarker = (text: string): boolean => /\b(s\.\s?f\.|n\.\s?d\.)/i.test(text);

export function extractReferenceDoi(text: string): string | null {
    const doiUrl = text.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\S+)/i);
    const raw = doiUrl?.[1] ?? text.match(/\b(10\.\d{4,}\/\S+)/)?.[1];
    return raw ? raw.replace(/[.,;)\]]+$/, '') : null;
}

export function extractReferenceUrls(text: string): string[] {
    return [...new Set((text.match(/https?:\/\/[^\s<>"]+/gi) ?? [])
        .map(url => url.replace(/[.,;)\]]+$/, ''))
        .filter(url => !/(?:dx\.)?doi\.org\//i.test(url)))];
}

/** Consulta para la búsqueda bibliográfica: el texto sin enlaces, DOI ni marcas de formato. */
function bibliographicQuery(text: string): string {
    return text
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/\b10\.\d{4,}\/\S+/g, ' ')
        .replace(/[*_[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
}

function compareYears(text: string, work: CrossRefWork): ReferenceIssue | null {
    const expected = workYears(work);
    const declared = referenceYears(text);
    if (expected.length === 0 || declared.length === 0 || hasUndatedMarker(text)) return null;
    return declared.some(year => expected.includes(year)) ? null : { kind: 'year', expected };
}

const matchOf = (work: CrossRefWork) => ({
    title: work.title?.[0] ?? '',
    year: workYears(work)[0] ?? '',
    ...(work.DOI ? { doi: work.DOI } : {}),
    ...(work.URL ? { url: work.URL } : {}),
});

async function checkLinks(index: number, urls: string[], deps: ReferenceVerificationDeps, notFoundDetail: string): Promise<ReferenceCheck> {
    if (urls.length === 0) {
        return { index, status: 'not_found', detail: notFoundDetail, issues: [] };
    }
    try {
        const results = await deps.checkUrls(urls.slice(0, 2));
        if (results.some(result => result.alive)) {
            return { index, status: 'verified', detail: 'No figura en CrossRef, pero su enlace está disponible.', issues: [] };
        }
        if (results.every(result => result.uncertain)) {
            return { index, status: 'unverifiable', detail: 'No se pudo comprobar el enlace automáticamente.', issues: [] };
        }
        return { index, status: 'broken_link', detail: 'El enlace de la referencia no responde.', issues: [] };
    } catch {
        return { index, status: 'unverifiable', detail: 'No se pudo comprobar el enlace.', issues: [] };
    }
}

export async function verifyReference(index: number, text: string, deps: ReferenceVerificationDeps): Promise<ReferenceCheck> {
    const doi = extractReferenceDoi(text);
    const urls = extractReferenceUrls(text);

    if (doi) {
        let work: CrossRefWork | undefined;
        try {
            work = (await deps.resolveDoi(doi).catch(async (error: unknown) => {
                // One retry for a rate limit or a network hiccup; a 404 is an answer, not a failure.
                if (!isTransientError(error instanceof Error ? error.message : String(error))) throw error;
                await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
                return deps.resolveDoi(doi);
            })).raw;
        } catch (error) {
            // CrossRef does not know it (404) or could not answer: doi.org says whether the DOI is
            // registered with any agency (DataCite, mEDRA…), and is not subject to CrossRef's limits.
            const registered = await deps.isDoiRegistered(doi).catch(() => null);
            if (registered === true) return { index, status: 'verified', detail: 'El DOI está registrado.', issues: [] };
            if (registered === false) return { index, status: 'doi_not_found', detail: `El DOI ${doi} no está registrado.`, issues: [] };
            const message = error instanceof Error ? error.message : String(error);
            return { index, status: 'unverifiable', detail: crossRefStatus(message) === 404 ? 'No se pudo confirmar el DOI.' : 'No se pudo consultar el DOI.', issues: [] };
        }
        if (!work) return { index, status: 'verified', detail: 'El DOI está registrado.', issues: [] };

        const { coverage, tokens } = titleCoverage(text, work.title?.[0] ?? '');
        if (tokens >= 2 && coverage < 0.5 && !authorsMatch(text, work)) {
            return {
                index,
                status: 'mismatch',
                detail: 'El DOI corresponde a otra obra.',
                issues: [{ kind: 'doi_other_work', doi, foundTitle: work.title?.[0] ?? '' }],
                match: matchOf(work),
            };
        }
        const yearIssue = compareYears(text, work);
        return yearIssue
            ? { index, status: 'mismatch', detail: 'El año no coincide con el registro del DOI.', issues: [yearIssue], match: matchOf(work) }
            : { index, status: 'verified', detail: 'El DOI resuelve a esta obra.', issues: [], match: matchOf(work) };
    }

    const hits = await deps.searchBibliographic(bibliographicQuery(text)).catch(() => null);
    if (hits === null) {
        return urls.length > 0
            ? checkLinks(index, urls, deps, '')
            : { index, status: 'unverifiable', detail: 'No se pudo consultar CrossRef.', issues: [] };
    }
    const candidates = hits
        .map(hit => ({ hit, ...titleCoverage(text, hit.title) }))
        .filter(candidate => candidate.tokens >= 2 && candidate.coverage >= 0.8 && authorsMatch(text, candidate.hit.raw));
    if (candidates.length > 0) {
        // A search returns reprints, translations and duplicates of the same title: only a record
        // whose year agrees with the reference is taken as that edition (and its DOI proposed).
        // A title found only under another year confirms the work exists, never that the year is wrong.
        const declaredYears = referenceYears(text);
        const sameEdition = candidates.find(candidate => workYears(candidate.hit.raw).some(year => declaredYears.includes(year)));
        if (!sameEdition) {
            return { index, status: 'verified', detail: 'Localizada en CrossRef (otra edición o registro).', issues: [], match: matchOf(candidates[0].hit.raw) };
        }
        const doi = sameEdition.hit.raw.DOI;
        return {
            index,
            status: 'verified',
            detail: 'Localizada en CrossRef.',
            issues: doi ? [{ kind: 'missing_doi', doi }] : [],
            match: matchOf(sameEdition.hit.raw),
        };
    }
    return checkLinks(index, urls, deps, 'No se localizó en CrossRef y no tiene enlace.');
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;
    const run = async () => {
        while (next < items.length) {
            const current = next;
            next += 1;
            results[current] = await worker(items[current]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
    return results;
}

export async function verifyReferences(
    references: Array<{ index: number; text: string }>,
    deps: ReferenceVerificationDeps,
    /** Al abortarse, las referencias aún no revisadas quedan como no verificables. */
    signal?: AbortSignal,
): Promise<ReferenceVerificationResult> {
    const usable = references.filter(reference => reference.text.trim().length >= 20);
    const selected = usable.slice(0, MAX_VERIFIED_REFERENCES);
    const checks = await mapWithConcurrency(
        selected,
        bibliographicConcurrency(),
        reference => signal?.aborted
            ? Promise.resolve<ReferenceCheck>({ index: reference.index, status: 'unverifiable', detail: 'Se agotó el tiempo de verificación.', issues: [] })
            : verifyReference(reference.index, reference.text, deps)
                .catch((): ReferenceCheck => ({ index: reference.index, status: 'unverifiable', detail: 'No se pudo verificar.', issues: [] })),
    );
    return { checks, summary: summarizeReferenceChecks(checks, usable.length - selected.length) };
}

export function summarizeReferenceChecks(checks: ReferenceCheck[], skipped: number): ReferenceVerificationSummary {
    const count = (predicate: (check: ReferenceCheck) => boolean) => checks.filter(predicate).length;
    return {
        checked: checks.length,
        verified: count(check => check.status === 'verified' && check.issues.length === 0),
        withIssues: count(check => check.status === 'mismatch' || check.status === 'doi_not_found' || (check.status === 'verified' && check.issues.length > 0)),
        notFound: count(check => check.status === 'not_found'),
        brokenLinks: count(check => check.status === 'broken_link'),
        unverifiable: count(check => check.status === 'unverifiable'),
        skipped,
    };
}

// ── Paso 2: búsqueda web ──────────────────────────────────────────────────────

export const MAX_WEB_VERIFIED_REFERENCES = 15;

type WebSearchEvidence = { text: string; sources: Array<{ title: string; uri: string }> };

export interface WebVerificationDeps {
    /**
     * Motor de búsqueda de la app (Gemini, Z.ai, Serper, Brave…). Ausente cuando el
     * acceso busca con la herramienta nativa del modelo (Codex, OpenAI, Anthropic, Gemini 3).
     */
    searchWeb?: (query: string) => Promise<WebSearchEvidence>;
    /** Modelo que decide si los resultados son la obra; busca él mismo cuando no hay searchWeb. */
    judge: (system: string, user: string) => Promise<string>;
    checkUrls: ReferenceVerificationDeps['checkUrls'];
}

/** Lo que el paso 1 no pudo confirmar: no localizado, no consultable o con el enlace caído. */
export function needsWebVerification(check: ReferenceCheck): boolean {
    return check.status === 'not_found' || check.status === 'unverifiable' || check.status === 'broken_link';
}

export const WEB_JUDGE_SYSTEM = `Eres un verificador bibliográfico. Decides si cada referencia corresponde a una obra que existe en internet.
Reglas:
- "found" solo si encontraste una página concreta de ESA obra: mismo título (o su traducción oficial), mismo autor o entidad y año compatible. Da su URL exacta.
- "not_found" si buscaste y no aparece ninguna obra con esos datos.
- "uncertain" si los resultados son ambiguos, parciales o de otra edición u obra parecida.
- Nunca inventes una URL ni des por encontrada una obra por un título parecido.
Responde ÚNICAMENTE con JSON: {"results":[{"id":<número entre corchetes>,"verdict":"found|not_found|uncertain","url":"https://…","note":"motivo breve en español"}]}`;

function buildJudgePrompt(targets: Array<{ index: number; text: string }>, evidence: Map<number, WebSearchEvidence | null> | null): string {
    const items = targets.map(target => {
        const lines = [`[${target.index}] ${target.text.replace(/\s+/g, ' ').trim().slice(0, 600)}`];
        if (evidence) {
            const found = evidence.get(target.index);
            if (!found) {
                lines.push('Resultados de búsqueda: (la búsqueda falló)');
            } else {
                lines.push(`Resultados de búsqueda:\n${found.text.slice(0, 1500)}`);
                if (found.sources.length > 0) {
                    lines.push(`Fuentes: ${found.sources.slice(0, 6).map(source => `${source.title} <${source.uri}>`).join(' | ')}`);
                }
            }
        }
        return lines.join('\n');
    });
    return evidence
        ? `Decide, solo con los resultados de búsqueda de cada referencia, si la obra existe. La URL de "found" debe ser una de sus Fuentes.\n\n${items.join('\n\n')}`
        : `Busca en internet cada referencia (una búsqueda por referencia, con su título y su autor o entidad) y decide si la obra existe.\n\n${items.join('\n\n')}`;
}

export function parseWebJudgeResponse(raw: string): Map<number, WebReferenceEvidence> {
    let parsed: unknown;
    try { parsed = robustJsonParse(extractJsonObject(raw), jsonrepair); } catch { return new Map(); }
    const results = parsed && typeof parsed === 'object' && Array.isArray((parsed as { results?: unknown }).results)
        ? (parsed as { results: unknown[] }).results
        : [];
    const byIndex = new Map<number, WebReferenceEvidence>();
    for (const item of results) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        const index = Number(record.id);
        if (!Number.isInteger(index)) continue;
        const verdict: WebVerdict = record.verdict === 'found' || record.verdict === 'not_found' ? record.verdict : 'uncertain';
        const url = typeof record.url === 'string' && /^https?:\/\//i.test(record.url.trim()) ? record.url.trim() : undefined;
        const note = typeof record.note === 'string' && record.note.trim() ? record.note.trim().slice(0, 240) : undefined;
        byIndex.set(index, { verdict, ...(url ? { url } : {}), ...(note ? { note } : {}) });
    }
    return byIndex;
}

/**
 * Paso 2: busca en la web las referencias que el paso 1 no resolvió. Un "found"
 * solo se acepta con una URL que responda y, con el motor de la app, que esté
 * entre las fuentes devueltas: así el modelo no puede confirmar una obra con un
 * enlace inventado.
 */
export async function webVerifyReferences(
    targets: Array<{ index: number; text: string }>,
    deps: WebVerificationDeps,
): Promise<Map<number, WebReferenceEvidence>> {
    const selected = targets.slice(0, MAX_WEB_VERIFIED_REFERENCES);
    if (selected.length === 0) return new Map();

    let evidence: Map<number, WebSearchEvidence | null> | null = null;
    if (deps.searchWeb) {
        const searchWeb = deps.searchWeb;
        const results = await mapWithConcurrency(selected, WEB_CONCURRENCY, target =>
            searchWeb(bibliographicQuery(target.text)).catch(() => null));
        evidence = new Map(selected.map((target, i) => [target.index, results[i]]));
    }

    const verdicts = parseWebJudgeResponse(await deps.judge(WEB_JUDGE_SYSTEM, buildJudgePrompt(selected, evidence)));
    const accepted = new Map<number, WebReferenceEvidence>();
    const candidates: Array<{ index: number; evidence: WebReferenceEvidence }> = [];
    for (const target of selected) {
        const verdict = verdicts.get(target.index);
        if (!verdict) continue;
        if (verdict.verdict !== 'found') {
            accepted.set(target.index, verdict);
            continue;
        }
        const sources = evidence ? evidence.get(target.index)?.sources.map(source => source.uri) ?? [] : null;
        if (!verdict.url || (sources && !sources.includes(verdict.url))) {
            accepted.set(target.index, { verdict: 'uncertain', ...(verdict.note ? { note: verdict.note } : {}) });
            continue;
        }
        candidates.push({ index: target.index, evidence: verdict });
    }
    if (candidates.length > 0) {
        const links = await deps.checkUrls(candidates.map(candidate => candidate.evidence.url!)).catch(() => null);
        candidates.forEach((candidate, i) => {
            const link = links?.[i];
            const dead = link ? !link.alive && !link.uncertain : false;
            accepted.set(candidate.index, dead
                ? { verdict: 'uncertain', ...(candidate.evidence.note ? { note: candidate.evidence.note } : {}) }
                : candidate.evidence);
        });
    }
    return accepted;
}

/** Aplica el resultado del paso 2 sobre las comprobaciones del paso 1. */
export function mergeWebEvidence(checks: ReferenceCheck[], evidence: Map<number, WebReferenceEvidence>): ReferenceCheck[] {
    return checks.map(check => {
        const web = evidence.get(check.index);
        if (!web || !needsWebVerification(check)) return check;
        if (web.verdict === 'found' && check.status !== 'broken_link') {
            return { ...check, status: 'verified', detail: 'Confirmada con búsqueda web.', web };
        }
        if (web.verdict === 'not_found' && check.status === 'unverifiable') {
            return { ...check, status: 'not_found', detail: 'No se localizó en la búsqueda web.', web };
        }
        return { ...check, web };
    });
}

/**
 * Los dos pasos completos: CrossRef/doi.org y, para lo que quede sin confirmar,
 * la búsqueda web. Cada paso tiene su propio tiempo máximo; si la búsqueda web
 * falla o se agota, se conserva lo obtenido en el paso 1.
 */
export async function runTwoStepReferenceVerification(
    references: Array<{ index: number; text: string }>,
    options: {
        bibliographic: ReferenceVerificationDeps;
        web: { deps: WebVerificationDeps; mode: 'engine' | 'model' } | null;
        signal?: AbortSignal;
        bibliographicBudgetMs?: number;
        webBudgetMs?: number;
    },
): Promise<{ checks: ReferenceCheck[]; summary: ReferenceVerificationSummary }> {
    const timed = (ms: number) => options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
    const first = await verifyReferences(references, options.bibliographic, timed(options.bibliographicBudgetMs ?? 45_000));
    let checks = first.checks;
    const pending = checks.filter(needsWebVerification);
    let webChecked = 0;
    if (options.web && pending.length > 0 && !options.signal?.aborted) {
        const textByIndex = new Map(references.map(reference => [reference.index, reference.text]));
        const targets = pending.map(check => ({ index: check.index, text: textByIndex.get(check.index) ?? '' }));
        webChecked = Math.min(targets.length, MAX_WEB_VERIFIED_REFERENCES);
        const deadline = timed(options.webBudgetMs ?? 120_000);
        const evidence = await Promise.race([
            webVerifyReferences(targets, options.web.deps).catch(() => new Map<number, WebReferenceEvidence>()),
            new Promise<Map<number, WebReferenceEvidence>>(resolve => {
                deadline.addEventListener('abort', () => resolve(new Map()), { once: true });
            }),
        ]);
        checks = mergeWebEvidence(checks, evidence);
    }
    return {
        checks,
        summary: {
            ...summarizeReferenceChecks(checks, first.summary.skipped),
            ...(pending.length > 0 ? { webChecked, webSearch: options.web ? options.web.mode : 'unavailable' as const } : {}),
        },
    };
}

const excerptOf = (text: string): string => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
};

/** Hallazgos del análisis a partir de las comprobaciones; las referencias correctas no generan ninguno. */
export function referenceChecksToFindings(checks: ReferenceCheck[], textByIndex: Map<number, string>): AnalysisFinding[] {
    const findings: AnalysisFinding[] = [];
    const push = (check: ReferenceCheck, key: string, severity: AnalysisSeverity, title: string, detail: string, suggestion: string) => {
        findings.push({
            id: `ref-${check.index}-${key}`,
            severity,
            category: 'referencias',
            title,
            detail,
            excerpt: excerptOf(textByIndex.get(check.index) ?? ''),
            suggestion,
            blockIndices: [check.index],
        });
    };

    for (const check of checks) {
        if (check.status === 'doi_not_found') {
            const doi = extractReferenceDoi(textByIndex.get(check.index) ?? '') ?? '';
            push(check, 'doi', 'critical', 'DOI inexistente',
                `Verificado en internet: el DOI ${doi} no está registrado en doi.org ni en CrossRef.`,
                `Revisa el DOI de la referencia: corrígelo con el de la fuente original o elimínalo si la obra no tiene DOI. No inventes un DOI.`);
        }
        if (check.status === 'broken_link') {
            const elsewhere = check.web?.verdict === 'found' ? check.web.url : undefined;
            push(check, 'link', 'warning', 'Enlace que no responde',
                elsewhere
                    ? `Verificado en internet: el enlace de la referencia no responde, pero la obra está disponible en ${elsewhere}.`
                    : 'Verificado en internet: el enlace de la referencia no responde y la obra no figura en CrossRef.',
                elsewhere
                    ? `Reemplaza el enlace de la referencia por ${elsewhere}.`
                    : 'Comprueba el enlace de la referencia y reemplázalo por la dirección vigente de la fuente, o por un enlace archivado si ya no está en línea.');
        }
        if (check.status === 'not_found') {
            const searchedWeb = check.web?.verdict === 'not_found';
            push(check, 'missing', searchedWeb ? 'warning' : 'suggestion',
                searchedWeb ? 'Referencia no encontrada en internet' : 'Referencia no localizada en internet',
                searchedWeb
                    ? `No aparece en CrossRef ni en una búsqueda web${check.web?.note ? ` (${check.web.note})` : ''}. Si no es un documento interno o inédito, puede tener datos erróneos o no existir.`
                    : check.web?.verdict === 'uncertain'
                        ? `No está en CrossRef y la búsqueda web no fue concluyente${check.web.note ? ` (${check.web.note})` : ''}. Puede ser un documento institucional que no está publicado en línea, pero conviene confirmarla.`
                        : 'No se encontró en CrossRef y no incluye enlace ni DOI. Puede ser un libro, una norma o un documento institucional que no está indexado, pero conviene confirmarla.',
                searchedWeb
                    ? 'Confirma que la fuente existe y corrige sus datos (autor, título, año); si no puedes respaldarla, reemplázala por una fuente verificable o elimínala junto con sus citas.'
                    : 'Confirma que la fuente existe y que sus datos son correctos; si está disponible en línea, agrega su URL o DOI.');
        }
        for (const issue of check.issues) {
            if (issue.kind === 'doi_other_work') {
                push(check, 'doi-other', 'critical', 'El DOI pertenece a otra obra',
                    `Verificado en internet: el DOI ${issue.doi} corresponde a «${issue.foundTitle}», no a la obra citada.`,
                    `Corrige el DOI de la referencia: el actual (${issue.doi}) es de «${issue.foundTitle}». Busca el DOI correcto de la obra citada o elimínalo.`);
            }
            if (issue.kind === 'year') {
                const years = issue.expected.join(' o ');
                push(check, 'year', 'warning', 'El año no coincide con el registro',
                    `Verificado en internet: según CrossRef la obra es de ${years}.`,
                    `Revisa el año de la referencia (según CrossRef es ${years}) y, si lo cambias, actualiza también sus citas en el texto.`);
            }
            if (issue.kind === 'missing_doi') {
                push(check, 'add-doi', 'suggestion', 'Falta el DOI disponible',
                    `Verificado en internet: la obra tiene DOI ${issue.doi} y la referencia no lo incluye.`,
                    `Agrega el DOI al final de la referencia como https://doi.org/${issue.doi}.`);
            }
        }
    }
    return findings;
}
