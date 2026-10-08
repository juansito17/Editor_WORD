import { NextResponse } from 'next/server';
import { jsonrepair } from 'jsonrepair';
import type { AiProviderId } from '@/lib/llm';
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
} from '@/lib/documentAnalysis';

export async function POST(req: Request) {
    try {
        const body = await req.json();
        const provider = (body.provider || 'gemini-cli') as AiProviderId;
        const blocks: AnalysisBlockInput[] = Array.isArray(body.blocks)
            ? body.blocks
                .filter((block: any) => block && Number.isInteger(block.index) && typeof block.text === 'string')
                .map((block: any) => ({ index: block.index, type: String(block.type || 'Paragraph'), text: block.text }))
            : [];

        const documentText = buildAnalysisDocument(blocks);
        if (!documentText) {
            return NextResponse.json({ error: 'El documento está vacío.' }, { status: 400 });
        }

        const isSrs = isSrsFormat(normalizeDocumentFormat(body.documentFormat, body.citationStyle));
        const styleLabel = getCitationStyleProfile(normalizeCitationStyle(body.citationStyle)).shortLabel;

        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({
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
        });

        const raw = await llm.complete(
            buildAnalysisSystemPrompt(styleLabel, isSrs),
            [{ role: 'user', content: buildAnalysisUserPrompt(documentText) }],
            { signal: req.signal },
        );

        let parsed: unknown;
        try {
            parsed = robustJsonParse(extractJsonObject(raw), jsonrepair);
        } catch {
            return NextResponse.json({ error: 'El modelo no devolvió un análisis válido. Intenta de nuevo.' }, { status: 502 });
        }

        const analysis = normalizeDocumentAnalysis(parsed, new Set(blocks.map(block => block.index)));
        return NextResponse.json({
            ...analysis,
            model: selectedProviderModel(provider, body),
            analyzedAt: Date.now(),
        });
    } catch (error: any) {
        if (error?.name === 'AbortError') {
            return NextResponse.json({ error: 'Análisis cancelado.' }, { status: 499 });
        }
        console.error('Error analyzing document:', error);
        return NextResponse.json({ error: error?.message || 'Error interno al analizar el documento.' }, { status: 500 });
    }
}
