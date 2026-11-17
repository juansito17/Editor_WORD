import { NextResponse } from 'next/server';
import { CreditsExhaustedError } from '@/lib/billing/meter';
import { jsonrepair } from 'jsonrepair';
import type { AiProviderId } from '@/lib/llm';
import type { LLMProvider } from '@/lib/llm/types';
import { providerAccessConfig, selectedProviderModel } from '@/lib/llm/modelSelection';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import { isSrsFormat, normalizeDocumentFormat } from '@/lib/documentFormat';
import { getCitationStyleProfile, normalizeCitationStyle } from '@/lib/citationStyle';
import {
    buildAnalysisDocument,
    buildAnalysisSystemPrompt,
    buildAnalysisUserPrompt,
    normalizeDocumentAnalysis,
    type AnalysisBlockInput,
    type AnalysisFinding,
    type DocumentAnalysis,
} from '@/lib/documentAnalysis';
import { automaticAccessConfig } from '@/lib/media/selectedAccess';
import { searchRuntimeCredentials } from '@/lib/media/searchCredentials';
import { isDoiRegistered, lookupCrossRefBibliographic, resolveDoi, verifyUrls } from '@/lib/referenceTools';
import {
    referenceChecksToFindings,
    runTwoStepReferenceVerification,
    type ReferenceVerificationDeps,
    type WebVerificationDeps,
} from '@/lib/referenceVerification';
import { performWebSearch, type WebSearchBackend } from '@/lib/searchService';
import { apiRoute } from '@/lib/auth/apiRoute';

const bibliographicDeps: ReferenceVerificationDeps = {
    resolveDoi,
    isDoiRegistered,
    searchBibliographic: query => lookupCrossRefBibliographic(query, { rows: 5 }),
    checkUrls: verifyUrls,
};

/** Search engines of the app that return results without going through the model. */
const ENGINE_BACKENDS: WebSearchBackend[] = ['gemini-cli', 'gemini-api', 'zai', 'serper', 'brave'];

/** The connection to the model closed while the response was streaming ("terminated", socket closed…). */
function isDroppedConnection(error: unknown): boolean {
    const err = error as { message?: unknown; code?: unknown; cause?: { message?: unknown; code?: unknown } } | null;
    const text = [err?.message, err?.code, err?.cause?.message, err?.cause?.code].filter(Boolean).join(' ');
    return /\bterminated\b|other side closed|UND_ERR_SOCKET|ECONNRESET|socket hang up/i.test(text);
}

/** Fields the selected access needs, shared by the analysis model and the web judge. */
function providerFields(body: Record<string, any>, provider: AiProviderId) {
    return {
        ...providerAccessConfig(body),
        type: provider,
        apiKey: body.apiKey,
        githubToken: body.githubToken,
        copilotModel: body.copilotModel,
        copilotReasoningEffort: body.copilotReasoningEffort,
        fallbackModels: body.fallbackModels,
        cliFallbackToApiEnabled: body.cliFallbackToApiEnabled,
        claudeCodePath: body.claudeCodePath,
        claudeCodeModel: body.claudeCodeModel,
        zaiModels: body.zaiModels,
        codexToken: body.codexToken,
        codexModel: body.codexModel,
        codexReasoningEffort: body.codexReasoningEffort,
        ollamaBaseUrl: body.ollamaBaseUrl,
        ollamaModelId: body.ollamaModelId,
        deepseekModel: body.deepseekModel,
    };
}

/**
 * Step 2 uses the same search the chat has: the app's engine when one is set,
 * or the model's own web search tool (Codex, OpenAI, Anthropic, Gemini 3).
 * null when the selected access has no web search.
 */
function webVerification(
    body: Record<string, any>,
    provider: AiProviderId,
    analysisLlm: LLMProvider,
    createProvider: (config: Record<string, unknown>) => LLMProvider,
    signal: AbortSignal,
): { deps: WebVerificationDeps; mode: 'engine' | 'model' } | null {
    if (body.automaticCapabilities !== true) return null;
    const search = automaticAccessConfig({ ...body, provider });
    const backend = search.webSearchBackend as WebSearchBackend;

    if (search.codexNativeWebSearchEnabled || search.nativeWebSearchEnabled) {
        const searchingLlm = createProvider({
            ...providerFields(body, provider),
            ...search,
            type: provider,
            // Live results: a cached index would miss recent or institutional pages.
            codexNativeWebSearchMode: 'live',
        });
        return {
            mode: 'model',
            deps: {
                judge: (system, user) => searchingLlm.complete(system, [{ role: 'user', content: user }], { signal }),
                checkUrls: verifyUrls,
            },
        };
    }

    if (ENGINE_BACKENDS.includes(backend)) {
        const credentials = searchRuntimeCredentials(search);
        const apiKey = backend === 'zai'
            ? credentials.zaiSearchApiKey
            : backend === 'serper' || backend === 'brave' ? search.alternativeSearchApiKey : credentials.effectiveApiKey;
        return {
            mode: 'engine',
            deps: {
                searchWeb: async query => (await performWebSearch(query, apiKey, search.webSearchPrimaryModel, undefined, backend)).result,
                judge: (system, user) => analysisLlm.complete(system, [{ role: 'user', content: user }], { signal }),
                checkUrls: verifyUrls,
            },
        };
    }
    return null;
}

async function runReferenceVerification(
    blocks: AnalysisBlockInput[],
    web: ReturnType<typeof webVerification>,
    signal: AbortSignal,
): Promise<{ findings: AnalysisFinding[]; summary: NonNullable<DocumentAnalysis['referenceVerification']> }> {
    const references = blocks.filter(block => block.isReference).map(block => ({ index: block.index, text: block.text }));
    try {
        const { checks, summary } = await runTwoStepReferenceVerification(references, { bibliographic: bibliographicDeps, web, signal });
        return { findings: referenceChecksToFindings(checks, new Map(references.map(reference => [reference.index, reference.text]))), summary };
    } catch (error: any) {
        return {
            findings: [],
            summary: { checked: 0, verified: 0, withIssues: 0, notFound: 0, brokenLinks: 0, unverifiable: references.length, skipped: 0, error: error?.message || 'No se pudo verificar en internet.' },
        };
    }
}

async function handlePOST(req: Request) {
    try {
        const body = await req.json();
        const provider = (body.provider || 'gemini-cli') as AiProviderId;
        const blocks: AnalysisBlockInput[] = Array.isArray(body.blocks)
            ? body.blocks
                .filter((block: any) => block && Number.isInteger(block.index) && typeof block.text === 'string')
                .map((block: any) => ({
                    index: block.index,
                    type: String(block.type || 'Paragraph'),
                    text: block.text,
                    isReference: block.isReference === true || block.type === 'Reference',
                }))
            : [];

        const documentText = buildAnalysisDocument(blocks);
        if (!documentText) {
            return NextResponse.json({ error: 'El documento está vacío.' }, { status: 400 });
        }

        const isSrs = isSrsFormat(normalizeDocumentFormat(body.documentFormat, body.citationStyle));
        const styleLabel = getCitationStyleProfile(normalizeCitationStyle(body.citationStyle)).shortLabel;

        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider(providerFields(body, provider));

        // The reference check runs alongside the model, so it adds little to the wait.
        const verifyOnline = body.verifyReferences !== false && blocks.some(block => block.isReference);
        const verification = verifyOnline
            ? runReferenceVerification(blocks, webVerification(body, provider, llm, createProvider, req.signal), req.signal)
            : null;

        const analyze = () => llm.complete(
            buildAnalysisSystemPrompt(styleLabel, isSrs, verifyOnline),
            [{ role: 'user', content: buildAnalysisUserPrompt(documentText) }],
            { signal: req.signal },
        );
        let raw: string;
        try {
            raw = await analyze();
        } catch (error) {
            // A stream cut mid-response is not retried by the providers; nothing was shown yet, so
            // the analysis can start over once.
            if (req.signal.aborted || !isDroppedConnection(error)) throw error;
            console.warn('Análisis: la conexión con el modelo se cortó; reintentando una vez.');
            try {
                raw = await analyze();
            } catch (retryError) {
                if (req.signal.aborted || !isDroppedConnection(retryError)) throw retryError;
                return NextResponse.json({ error: 'Se cortó la conexión con el modelo dos veces seguidas. Intenta de nuevo en un momento.' }, { status: 502 });
            }
        }

        let parsed: unknown;
        try {
            parsed = robustJsonParse(extractJsonObject(raw), jsonrepair);
        } catch {
            return NextResponse.json({ error: 'El modelo no devolvió un análisis válido. Intenta de nuevo.' }, { status: 502 });
        }

        const analysis = normalizeDocumentAnalysis(parsed, new Set(blocks.map(block => block.index)));
        if (verification) {
            const { findings, summary } = await verification;
            const severityRank = { critical: 0, warning: 1, suggestion: 2 } as const;
            analysis.findings = [...findings, ...analysis.findings]
                .sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
            analysis.referenceVerification = summary;
        }
        return NextResponse.json({
            ...analysis,
            model: selectedProviderModel(provider, body),
            analyzedAt: Date.now(),
        });
    } catch (error: any) {
        // Out of AI credit: `apiRoute` answers 402, which the client turns into the plans offer.
        if (error instanceof CreditsExhaustedError) throw error;
        if (error?.name === 'AbortError') {
            return NextResponse.json({ error: 'Análisis cancelado.' }, { status: 499 });
        }
        console.error('Error analyzing document:', error);
        return NextResponse.json({ error: error?.message || 'Error interno al analizar el documento.' }, { status: 500 });
    }
}

export const POST = apiRoute(handlePOST, { aiRequest: true });
