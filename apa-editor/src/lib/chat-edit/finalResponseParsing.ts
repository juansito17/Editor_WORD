import { jsonrepair } from 'jsonrepair';
import { sanitizeJsonControlChars } from '@/lib/jsonUtils';
import { findSeparatorSpan } from '@/lib/chat-edit/editLoopUtils';

export type SplitFinalResponseResult = {
    jsonRaw: string;
    explanationText: string;
    sepEndIdx: number;
};

export function stripJsonCodeFences(raw: string): string {
    let jsonRaw = raw.trim();
    if (jsonRaw.toLowerCase().startsWith('```json')) jsonRaw = jsonRaw.slice(7).trim();
    else if (jsonRaw.startsWith('```')) jsonRaw = jsonRaw.slice(3).trim();
    if (jsonRaw.endsWith('```')) jsonRaw = jsonRaw.slice(0, -3).trim();
    return jsonRaw;
}

export function splitFinalResponse(finalText: string): SplitFinalResponseResult {
    const SEP = '---JSON---';
    const EXP_SEP = '---EXPLICACIÓN---';
    const EXP_SEP_ASCII = '---EXPLICACION---';
    const sepSpan = findSeparatorSpan(finalText, SEP);
    const sepEndIdx = sepSpan?.end ?? -1;
    let jsonRaw = '';
    let explanationText = '';

    if (sepSpan) {
        explanationText = finalText.slice(0, sepSpan.start).trim();
        const afterSep = finalText.slice(sepEndIdx);
        const expSepSpan = findSeparatorSpan(afterSep, EXP_SEP) ?? findSeparatorSpan(afterSep, EXP_SEP_ASCII);
        if (expSepSpan) {
            jsonRaw = afterSep.slice(0, expSepSpan.start).trim();
            explanationText = afterSep.slice(expSepSpan.end).trim() || explanationText;
        } else {
            jsonRaw = afterSep.trim();
        }
    } else {
        const expSepSpan = findSeparatorSpan(finalText, EXP_SEP) ?? findSeparatorSpan(finalText, EXP_SEP_ASCII);
        if (expSepSpan) {
            explanationText = finalText.slice(expSepSpan.end).trim();
        }
    }

    return { jsonRaw, explanationText, sepEndIdx };
}

export function recoverJsonFromFinalText(params: {
    finalText: string;
    jsonRaw: string;
    explanationText: string;
    sepEndIdx: number;
    hasDocument: boolean;
}): SplitFinalResponseResult {
    let jsonRaw = stripJsonCodeFences(params.jsonRaw);
    let explanationText = params.explanationText;
    let sepEndIdx = params.sepEndIdx;
    let jStart = jsonRaw.indexOf('{');
    let jEnd = jsonRaw.lastIndexOf('}');

    if ((sepEndIdx === -1 || jStart === -1 || jEnd === -1) && params.hasDocument) {
        const bufferJsonStart = params.finalText.indexOf('{');
        const bufferJsonEnd = params.finalText.lastIndexOf('}');
        if (bufferJsonStart !== -1 && bufferJsonEnd > bufferJsonStart) {
            const candidate = params.finalText.slice(bufferJsonStart, bufferJsonEnd + 1);
            try {
                const fallbackParsed = JSON.parse(jsonrepair(sanitizeJsonControlChars(candidate)));
                if (fallbackParsed && (Array.isArray(fallbackParsed.ops) || fallbackParsed.blocks !== undefined)) {
                    jsonRaw = candidate;
                    sepEndIdx = bufferJsonStart;
                    if (!explanationText) {
                        explanationText = [
                            params.finalText.slice(0, bufferJsonStart),
                            params.finalText.slice(bufferJsonEnd + 1),
                        ].join('\n').replace(/```(?:json)?\s*```/gi, '').trim();
                    }
                }
            } catch {
                // Not valid JSON; keep the original split result.
            }
        }
    }

    return { jsonRaw, explanationText, sepEndIdx };
}

export function buildMissingJsonRetryContext(blocks: any[] | null | undefined): string {
    const retryTocLines = (blocks ?? []).slice(0, 20).map((block: any, index: number) =>
        `[${index}] ${block.type} | ${String(block.text ?? block?.metadata?.title ?? '').slice(0, 60)}`
    );
    const retryLastIdx = (blocks ?? []).length - 1;

    return [
        '',
        '',
        '⚠️ [CORRECCIÓN] Tu respuesta anterior no incluyó ---JSON---. Los cambios NO fueron aplicados.',
        'EN ESTE INTENTO TU RESPUESTA DEBE EMPEZAR ASÍ (sin ningún texto antes):',
        '---JSON---',
        `{"ops":[...] o "blocks":null}`,
        '---EXPLICACIÓN---',
        'Tu explicación aquí.',
        '',
        `Para insertar al final: {"op":"insert","after":${retryLastIdx},"block":{...}}`,
        '',
        'ÍNDICE del documento (orientación rápida):',
        ...retryTocLines,
    ].join('\n');
}

export function parseLegacyJsonResponse(params: {
    buffer: string;
    sepEndIdx: number;
    expSep: string;
    hasDocument: boolean;
}): {
    jsonRaw: string;
    explanationOverride: string;
    sepEndIdx: number;
    jStart: number;
    jEnd: number;
} {
    let jsonRaw = '';
    let explanationOverride = '';
    let sepEndIdx = params.sepEndIdx;

    if (sepEndIdx !== -1) {
        const afterSep = params.buffer.slice(sepEndIdx);
        const expSepIdx = afterSep.indexOf(params.expSep);
        if (expSepIdx !== -1) {
            jsonRaw = afterSep.slice(0, expSepIdx).trim();
            explanationOverride = afterSep.slice(expSepIdx + params.expSep.length).trim();
        } else {
            jsonRaw = afterSep.trim();
        }
    }

    jsonRaw = stripJsonCodeFences(jsonRaw);
    let jStart = jsonRaw.indexOf('{');
    let jEnd = jsonRaw.lastIndexOf('}');

    if ((sepEndIdx === -1 || jStart === -1 || jEnd === -1) && params.hasDocument) {
        const bufferJsonStart = params.buffer.indexOf('{');
        const bufferJsonEnd = params.buffer.lastIndexOf('}');
        if (bufferJsonStart !== -1 && bufferJsonEnd > bufferJsonStart) {
            const candidate = params.buffer.slice(bufferJsonStart, bufferJsonEnd + 1);
            try {
                const fallbackParsed = JSON.parse(jsonrepair(sanitizeJsonControlChars(candidate)));
                if (fallbackParsed && (Array.isArray(fallbackParsed.ops) || fallbackParsed.blocks !== undefined)) {
                    jsonRaw = candidate;
                    sepEndIdx = bufferJsonStart;
                    jStart = jsonRaw.indexOf('{');
                    jEnd = jsonRaw.lastIndexOf('}');
                }
            } catch {
                // Not valid JSON; keep the original parse result.
            }
        }
    }

    return { jsonRaw, explanationOverride, sepEndIdx, jStart, jEnd };
}
