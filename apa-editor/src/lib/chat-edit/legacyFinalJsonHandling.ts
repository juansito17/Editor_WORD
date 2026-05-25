import { addStep } from '@/lib/thinkingChain';
import type { ReasoningStep, ThinkingChain } from '@/lib/thinkingChain';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import {
    buildMissingJsonRetryContext,
    parseLegacyJsonResponse,
} from './finalResponseParsing';

export type LegacyFinalJsonHandlingResult =
    | { action: 'parsed'; parsed: any; explanationOverride: string | null; sepMatchIdx: number; sepEndIdx: number }
    | { action: 'retry'; retryGenContext: string; sepEndIdx: number }
    | { action: 'return'; sepEndIdx: number };

export async function handleLegacyFinalJsonParsing(params: {
    buffer: string;
    sepMatchIdx: number;
    sepEndIdx: number;
    expSep: string;
    hasDocument: boolean;
    generationAttempt: number;
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    blocks: any[] | null | undefined;
    streaming: boolean;
    send: (data: object) => Promise<void>;
    info: (message: string) => void;
    jsonrepair: (input: string) => string;
}): Promise<LegacyFinalJsonHandlingResult> {
    const parsedLegacyJson = parseLegacyJsonResponse({
        buffer: params.buffer,
        sepEndIdx: params.sepEndIdx,
        expSep: params.expSep,
        hasDocument: params.hasDocument,
    });
    const { jsonRaw, explanationOverride, jStart, jEnd } = parsedLegacyJson;
    const sepEndIdx = parsedLegacyJson.sepEndIdx;

    if (sepEndIdx === -1 || jStart === -1 || jEnd === -1) {
        if (params.hasDocument && params.generationAttempt < 2) {
            await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'failed' } });
            params.info(`[gen] retry: no JSON separator in ${params.buffer.length}-char buffer`);
            const retryStep = addStep(params.chain, {
                phase: 'reflect',
                label: 'Reintentando - falto JSON',
                detail: 'El modelo omitio la respuesta estructurada',
                outcome: 'failed',
            });
            await params.send({ reasoning_step: retryStep });
            return {
                action: 'retry',
                retryGenContext: buildMissingJsonRetryContext(params.blocks),
                sepEndIdx,
            };
        }

        await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'ok' } });
        if (params.streaming) await params.send({ delta: params.buffer });
        await params.send({ blocks: null, explanation: params.buffer.trim() });
        return { action: 'return', sepEndIdx };
    }

    try {
        const jsonToParse = extractJsonObject(jsonRaw);
        const parsed = robustJsonParse(jsonToParse, params.jsonrepair);
        return {
            action: 'parsed',
            parsed,
            explanationOverride,
            sepMatchIdx: params.sepMatchIdx,
            sepEndIdx,
        };
    } catch (parseError: any) {
        console.error('Failed to parse AI JSON response:', {
            error: parseError.message,
            position: parseError.position,
            jsonRawPreview: jsonRaw.slice(0, 500) + '...',
            bufferLength: params.buffer.length,
            sepEndIdx,
        });
        if (params.hasDocument && params.generationAttempt < 2) {
            await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'failed' } });
            const retryGenContext = [
                '\n\n[ERROR] Tu respuesta anterior contenia JSON malformado que no se pudo parsear.',
                'EN ESTE INTENTO devuelve el JSON corregido. Reglas criticas:',
                '- Usa \\n (escape) para saltos de linea dentro de strings, NUNCA newlines literales.',
                '- No uses comillas sin escapar dentro de strings.',
                '- Verifica que todos los { [ esten cerrados.',
            ].join('\n');
            const retryStep = addStep(params.chain, {
                phase: 'reflect',
                label: 'Reintentando - JSON malformado',
                detail: parseError.message?.slice(0, 80) ?? 'parse error',
                outcome: 'failed',
            });
            await params.send({ reasoning_step: retryStep });
            return { action: 'retry', retryGenContext, sepEndIdx };
        }

        await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'partial' } });
        if (params.streaming) await params.send({ delta: params.buffer });
        await params.send({ blocks: null, explanation: params.buffer.trim() });
        return { action: 'return', sepEndIdx };
    }
}
