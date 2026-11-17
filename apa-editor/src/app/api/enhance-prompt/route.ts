import { NextResponse } from 'next/server';
import { CreditsExhaustedError } from '@/lib/billing/meter';
import type { AiProviderId } from '@/lib/llm';
import { normalizeSpacingForProvider } from '@/lib/normalizeSpacing';
import { isSrsFormat, normalizeDocumentFormat } from '@/lib/documentFormat';
import { apiRoute } from '@/lib/auth/apiRoute';

async function handlePOST(req: Request) {
    try {
        const body = await req.json();
        const {
            prompt,
            history = [],
            provider = 'gemini-cli',
            apiKey,
            githubToken,
            copilotModel,
            copilotReasoningEffort,
            fallbackModels,
            cliFallbackToApiEnabled,
            claudeCodePath,
            claudeCodeModel,
            zaiModels,
            codexToken,
            codexModel,
            codexReasoningEffort,
            codexNativeWebSearchEnabled,
            codexNativeWebSearchMode,
            codexNativeWebSearchAllowedDomains,
            codexNativeWebSearchContextSize,
            ollamaBaseUrl,
            ollamaModelId,
            deepseekModel,
            documentFormat: rawDocumentFormat,
            citationStyle: rawCitationStyle,
        } = body;
        const isSrs = isSrsFormat(normalizeDocumentFormat(rawDocumentFormat, rawCitationStyle));

        if (!prompt) {
            return NextResponse.json({ error: 'Prompt is required' }, { status: 400 });
        }

        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({
            type: provider as AiProviderId,
            openaiApiKey: body.openaiApiKey,
            anthropicApiKey: body.anthropicApiKey,
            apiModel: body.apiModel,
            zaiEndpointId: body.zaiEndpointId,
            apiKey,
            githubToken,
            copilotModel,
            copilotReasoningEffort,
            fallbackModels,
            cliFallbackToApiEnabled,
            claudeCodePath,
            claudeCodeModel,
            zaiModels,
            codexToken,
            codexModel,
            codexReasoningEffort,
            codexNativeWebSearchEnabled,
            codexNativeWebSearchMode,
            codexNativeWebSearchAllowedDomains,
            codexNativeWebSearchContextSize,
            ollamaBaseUrl,
            ollamaModelId,
            deepseekModel,
        });

        const systemPrompt = `Eres un experto en ingeniería de prompts. Tu única tarea es mejorar el prompt proporcionado por el usuario para que un LLM estructurado (${isSrs ? 'editor de especificaciones de requisitos de software IEEE 830 con citas APA 7' : 'editor académico de documentos APA 7'}) lo entienda a la perfección y no cometa errores.
El prompt original es una instrucción que el usuario le quiere dar a un editor de documentos autónomo.
Reglas para la mejora:
1. Sé extremadamente literal y específico.
2. Si la petición es sobre modificar el formato, exige explícitamente que no se busque en internet ni se eliminen otras partes.
3. Si la petición requiere investigación, exige que use datos verificables con URL reales.
4. Mantén la esencia y el objetivo de la petición original del usuario, no le agregues tareas nuevas que no pidió.
5. Usa el historial de la conversación (si se provee) para darle contexto a tu prompt mejorado, haciéndolo auto-contenido. Por ejemplo, si el usuario dice "haz lo mismo para la tabla 2", el prompt mejorado debería especificar exactamente qué es "lo mismo" basado en la conversación anterior.
6. Devuelve ÚNICAMENTE el texto del nuevo prompt mejorado, sin introducciones ni comillas extra ni explicaciones.`;

        let historyText = '';
        if (history && history.length > 0) {
            historyText = "HISTORIAL DE CONVERSACIÓN RECIENTE:\n" + history.map((m: any) => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content}`).join("\n") + "\n\n";
        }

        const userPrompt = `${historyText}PROMPT ORIGINAL DEL USUARIO:\n${prompt}\n\nEscribe el prompt mejorado (únicamente el texto del prompt):`;

        const result = await llm.complete(systemPrompt, [{ role: 'user', content: userPrompt }]);

        return NextResponse.json({ enhancedPrompt: normalizeSpacingForProvider(result.trim(), provider) });
    } catch (error: any) {
        // Out of AI credit: `apiRoute` answers 402, which the client turns into the plans offer.
        if (error instanceof CreditsExhaustedError) throw error;
        console.error('Error enhancing prompt:', error);
        return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
    }
}

export const POST = apiRoute(handlePOST, { aiRequest: true });
