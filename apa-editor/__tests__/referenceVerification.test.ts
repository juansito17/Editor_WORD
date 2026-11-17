import { describe, expect, it, vi } from 'vitest';

import type { CrossRefWork } from '../src/lib/referenceTools';
import {
    extractReferenceDoi,
    extractReferenceUrls,
    referenceChecksToFindings,
    runTwoStepReferenceVerification,
    verifyReference,
    verifyReferences,
    webVerifyReferences,
    type ReferenceVerificationDeps,
    type WebVerificationDeps,
} from '../src/lib/referenceVerification';

const work = (overrides: Partial<CrossRefWork> = {}): CrossRefWork => ({
    title: ['Deep learning for sign language recognition'],
    author: [{ given: 'Ana', family: 'Gómez' }],
    issued: { 'date-parts': [[2021]] },
    DOI: '10.1234/slr.2021',
    ...overrides,
});

const hit = (raw: CrossRefWork) => ({ title: raw.title?.[0] ?? '', authors: '', year: '', source: '', doi: raw.DOI, raw });

const deps = (overrides: Partial<ReferenceVerificationDeps> = {}): ReferenceVerificationDeps => ({
    resolveDoi: vi.fn(async () => ({ raw: work() })),
    isDoiRegistered: vi.fn(async () => false),
    searchBibliographic: vi.fn(async () => []),
    checkUrls: vi.fn(async (urls: string[]) => urls.map(url => ({ url, alive: true }))),
    ...overrides,
});

const APA = 'Gómez, A. (2021). Deep learning for sign language recognition. *Journal of AI*, 3(2), 1-10.';

describe('verificación de referencias en internet', () => {
    it('extrae el DOI y separa los enlaces que no son de doi.org', () => {
        const text = `${APA} https://doi.org/10.1234/slr.2021. Disponible en https://example.org/paper.pdf.`;
        expect(extractReferenceDoi(text)).toBe('10.1234/slr.2021');
        expect(extractReferenceUrls(text)).toEqual(['https://example.org/paper.pdf']);
    });

    it('confirma una referencia cuyo DOI resuelve a la misma obra', async () => {
        const check = await verifyReference(0, `${APA} https://doi.org/10.1234/slr.2021`, deps());
        expect(check).toMatchObject({ status: 'verified', issues: [] });
    });

    it('detecta un DOI que pertenece a otra obra', async () => {
        const other = work({ title: ['Protein folding with molecular dynamics'], author: [{ family: 'Smith' }] });
        const check = await verifyReference(0, `${APA} https://doi.org/10.1234/slr.2021`, deps({ resolveDoi: async () => ({ raw: other }) }));
        expect(check.status).toBe('mismatch');
        expect(check.issues).toEqual([{ kind: 'doi_other_work', doi: '10.1234/slr.2021', foundTitle: 'Protein folding with molecular dynamics' }]);
    });

    it('detecta un año distinto al registrado, pero acepta cualquiera de las fechas de la obra', async () => {
        const wrongYear = APA.replace('2021', '2019');
        const mismatch = await verifyReference(0, `${wrongYear} https://doi.org/10.1234/slr.2021`, deps());
        expect(mismatch.issues).toEqual([{ kind: 'year', expected: ['2021'] }]);

        const onlineFirst = work({ issued: { 'date-parts': [[2021]] }, 'published-online': { 'date-parts': [[2020]] } });
        const accepted = await verifyReference(0, `${APA.replace('2021', '2020')} https://doi.org/10.1234/slr.2021`, deps({ resolveDoi: async () => ({ raw: onlineFirst }) }));
        expect(accepted.status).toBe('verified');
    });

    it('distingue un DOI inexistente de uno registrado fuera de CrossRef', async () => {
        const notInCrossRef = async () => { throw new Error('CrossRef 404 para DOI 10.5555/x'); };
        const text = `${APA} https://doi.org/10.5555/x`;
        expect((await verifyReference(0, text, deps({ resolveDoi: notInCrossRef, isDoiRegistered: async () => false }))).status).toBe('doi_not_found');
        expect((await verifyReference(0, text, deps({ resolveDoi: notInCrossRef, isDoiRegistered: async () => true }))).status).toBe('verified');
        expect((await verifyReference(0, text, deps({ resolveDoi: notInCrossRef, isDoiRegistered: async () => null }))).status).toBe('unverifiable');
    });

    it('si CrossRef no responde, decide doi.org; sin respuesta de ninguno queda sin verificar', async () => {
        // The retry waits 1.5 s; a fake clock skips it.
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        const verify = async (...args: Parameters<typeof verifyReference>) => {
            const check = verifyReference(...args);
            await vi.runAllTimersAsync();
            return check;
        };
        try {
            const saturated = vi.fn(async () => { throw new Error('CrossRef 429 para DOI 10.1234/slr.2021'); });
            const text = `${APA} https://doi.org/10.1234/slr.2021`;
            expect((await verify(0, text, deps({ resolveDoi: saturated, isDoiRegistered: async () => true }))).status).toBe('verified');
            expect(saturated).toHaveBeenCalledTimes(2); // un reintento ante el límite de peticiones
            expect((await verify(0, text, deps({ resolveDoi: saturated, isDoiRegistered: async () => false }))).status).toBe('doi_not_found');
            const offline = async () => { throw new Error('fetch failed'); };
            expect((await verify(0, text, deps({ resolveDoi: offline, isDoiRegistered: async () => null }))).status).toBe('unverifiable');
        } finally {
            vi.useRealTimers();
        }
    });

    it('los dígitos del propio DOI no se confunden con el código de error', async () => {
        const resolveDoi = vi.fn(async (doi: string) => { throw new Error(`CrossRef 404 para DOI ${doi}`); });
        const check = await verifyReference(0, `${APA} https://doi.org/10.9999/x.2021.555`, deps({ resolveDoi }));
        expect(check.status).toBe('doi_not_found');
        expect(resolveDoi).toHaveBeenCalledTimes(1); // un 404 es una respuesta: no se reintenta
    });

    it('sin DOI, la localiza en CrossRef y propone el DOI que le falta', async () => {
        const check = await verifyReference(0, APA, deps({ searchBibliographic: async () => [hit(work())] }));
        expect(check.status).toBe('verified');
        expect(check.issues).toEqual([{ kind: 'missing_doi', doi: '10.1234/slr.2021' }]);
    });

    it('una reimpresión de otro año confirma la obra sin acusar el año ni proponer su DOI', async () => {
        const reprint = work({ issued: { 'date-parts': [[2025]] }, DOI: '10.9/reprint' });
        const original = work({ DOI: '10.1234/slr.2021' });
        const onlyReprint = await verifyReference(0, APA, deps({ searchBibliographic: async () => [hit(reprint)] }));
        expect(onlyReprint).toMatchObject({ status: 'verified', issues: [] });
        const both = await verifyReference(0, APA, deps({ searchBibliographic: async () => [hit(reprint), hit(original)] }));
        expect(both.issues).toEqual([{ kind: 'missing_doi', doi: '10.1234/slr.2021' }]);
    });

    it('no acepta como coincidencia una obra con otro título o de otros autores', async () => {
        const similarTitleOtherAuthor = work({ author: [{ family: 'Pérez' }] });
        const check = await verifyReference(0, APA, deps({ searchBibliographic: async () => [hit(similarTitleOtherAuthor)] }));
        expect(check.status).toBe('not_found');
    });

    it('sin coincidencia en CrossRef usa el enlace: disponible, caído o no comprobable', async () => {
        const text = 'Ministerio de Educación. (2023). Lineamientos de inclusión. https://example.gov.co/lineamientos';
        expect((await verifyReference(0, text, deps())).status).toBe('verified');
        expect((await verifyReference(0, text, deps({ checkUrls: async urls => urls.map(url => ({ url, alive: false })) }))).status).toBe('broken_link');
        expect((await verifyReference(0, text, deps({ checkUrls: async urls => urls.map(url => ({ url, alive: false, uncertain: true })) }))).status).toBe('unverifiable');
    });

    it('si CrossRef no responde, la referencia sin enlace queda sin verificar y no como inexistente', async () => {
        const check = await verifyReference(0, 'Pérez, J. (2020). Un libro sin enlace. Editorial Ejemplo.', deps({ searchBibliographic: async () => null }));
        expect(check.status).toBe('unverifiable');
    });

    it('resume las comprobaciones, respeta el límite y marca como no verificadas las que no alcanzó', async () => {
        const references = Array.from({ length: 45 }, (_, index) => ({ index, text: `${APA} https://doi.org/10.1234/slr.2021` }));
        const result = await verifyReferences(references, deps());
        expect(result.summary).toMatchObject({ checked: 40, verified: 40, skipped: 5 });

        const controller = new AbortController();
        controller.abort();
        const aborted = await verifyReferences(references.slice(0, 3), deps(), controller.signal);
        expect(aborted.summary.unverifiable).toBe(3);
    });

    it('convierte los problemas en hallazgos de referencias anclados a su bloque', () => {
        const texts = new Map([[4, `${APA} https://doi.org/10.1234/bad`], [5, APA], [6, 'Fuente sin datos en línea.']]);
        const findings = referenceChecksToFindings([
            { index: 4, status: 'doi_not_found', detail: '', issues: [] },
            { index: 5, status: 'verified', detail: '', issues: [{ kind: 'missing_doi', doi: '10.1234/slr.2021' }] },
            { index: 6, status: 'not_found', detail: '', issues: [] },
            { index: 7, status: 'verified', detail: '', issues: [] },
        ], texts);
        expect(findings.map(finding => [finding.blockIndices[0], finding.severity, finding.category])).toEqual([
            [4, 'critical', 'referencias'],
            [5, 'suggestion', 'referencias'],
            [6, 'suggestion', 'referencias'],
        ]);
        expect(findings[0].detail).toContain('10.1234/bad');
        expect(findings[1].suggestion).toContain('https://doi.org/10.1234/slr.2021');
    });
});

describe('paso 2: búsqueda web de lo que CrossRef no resolvió', () => {
    const PEP = 'Politécnico Colombiano Jaime Isaza Cadavid. (2023). Proyecto Educativo del Programa de Ingeniería Informática.';
    const LEY = 'Congreso de Colombia. (2009). Ley 1346 de 2009. Diario Oficial No. 47.427.';
    const judgeWith = (results: unknown[]) => vi.fn(async () => JSON.stringify({ results }));
    const aliveLinks = vi.fn(async (urls: string[]) => urls.map(url => ({ url, alive: true })));

    it('con la búsqueda del modelo acepta "found" solo con una URL que responde', async () => {
        const deps: WebVerificationDeps = {
            judge: judgeWith([
                { id: 3, verdict: 'found', url: 'https://www.elpoli.edu.co/pep-informatica.pdf' },
                { id: 4, verdict: 'found', url: 'https://inventada.example/ley' },
                { id: 5, verdict: 'found' },
            ]),
            checkUrls: async urls => urls.map(url => ({ url, alive: !url.includes('inventada') })),
        };
        const evidence = await webVerifyReferences([{ index: 3, text: PEP }, { index: 4, text: LEY }, { index: 5, text: LEY }], deps);
        expect(evidence.get(3)).toEqual({ verdict: 'found', url: 'https://www.elpoli.edu.co/pep-informatica.pdf' });
        expect(evidence.get(4)?.verdict).toBe('uncertain');
        expect(evidence.get(5)?.verdict).toBe('uncertain');
    });

    it('con el motor de la app busca cada referencia y exige que la URL esté entre sus fuentes', async () => {
        const searchWeb = vi.fn(async (query: string) => ({
            text: `Resultados para ${query}`,
            sources: [{ title: 'PEP', uri: 'https://www.elpoli.edu.co/pep.pdf' }],
        }));
        const judge = judgeWith([
            { id: 3, verdict: 'found', url: 'https://www.elpoli.edu.co/pep.pdf' },
            { id: 4, verdict: 'found', url: 'https://otra-pagina.example/ley' },
        ]);
        const evidence = await webVerifyReferences([{ index: 3, text: PEP }, { index: 4, text: LEY }], { searchWeb, judge, checkUrls: aliveLinks });
        expect(searchWeb).toHaveBeenCalledTimes(2);
        expect(String((judge.mock.calls[0] as unknown[])[1])).toContain('Resultados para');
        expect(evidence.get(3)?.verdict).toBe('found');
        expect(evidence.get(4)?.verdict).toBe('uncertain');
    });

    it('una respuesta ilegible del modelo no confirma ni descarta nada', async () => {
        const evidence = await webVerifyReferences([{ index: 3, text: PEP }], { judge: async () => 'no sé', checkUrls: aliveLinks });
        expect(evidence.size).toBe(0);
    });

    it('combina los pasos: confirma con la web lo que CrossRef no tenía y endurece lo que la web tampoco encontró', async () => {
        const references = [
            { index: 0, text: `${APA} https://doi.org/10.1234/slr.2021` },
            { index: 1, text: PEP },
            { index: 2, text: LEY },
        ];
        const judge = judgeWith([
            { id: 1, verdict: 'found', url: 'https://www.elpoli.edu.co/pep.pdf' },
            { id: 2, verdict: 'not_found', note: 'no aparece en el Diario Oficial' },
        ]);
        const { checks, summary } = await runTwoStepReferenceVerification(references, {
            bibliographic: deps(),
            web: { mode: 'model', deps: { judge, checkUrls: aliveLinks } },
        });
        expect(checks.map(check => check.status)).toEqual(['verified', 'verified', 'not_found']);
        expect(String((judge.mock.calls[0] as unknown[])[1])).not.toContain('[0]');
        expect(summary).toMatchObject({ checked: 3, verified: 2, notFound: 1, webChecked: 2, webSearch: 'model' });

        const findings = referenceChecksToFindings(checks, new Map(references.map(reference => [reference.index, reference.text])));
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ severity: 'warning', title: 'Referencia no encontrada en internet', blockIndices: [2] });
        expect(findings[0].detail).toContain('Diario Oficial');
    });

    it('sin búsqueda web disponible conserva el paso 1 y lo indica', async () => {
        const { checks, summary } = await runTwoStepReferenceVerification([{ index: 1, text: PEP }], { bibliographic: deps(), web: null });
        expect(checks[0].status).toBe('not_found');
        expect(summary.webSearch).toBe('unavailable');
    });

    it('si la búsqueda web se pasa de tiempo, devuelve lo del paso 1', async () => {
        const never: WebVerificationDeps = { judge: () => new Promise<string>(() => {}), checkUrls: aliveLinks };
        const { checks } = await runTwoStepReferenceVerification([{ index: 1, text: PEP }], {
            bibliographic: deps(),
            web: { mode: 'model', deps: never },
            webBudgetMs: 50,
        });
        expect(checks[0].status).toBe('not_found');
    });

    it('un enlace caído con la obra encontrada en otra dirección propone reemplazarlo', () => {
        const [finding] = referenceChecksToFindings(
            [{ index: 2, status: 'broken_link', detail: '', issues: [], web: { verdict: 'found', url: 'https://nuevo.example/obra' } }],
            new Map([[2, 'Autor. (2020). Obra. https://viejo.example/obra']]),
        );
        expect(finding.suggestion).toBe('Reemplaza el enlace de la referencia por https://nuevo.example/obra.');
    });
});
