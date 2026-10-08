import { findSeparatorSpan } from '@/lib/chat-edit/editLoopUtils';

export type SplitFinalResponseResult = {
    jsonRaw: string;
    explanationText: string;
    sepEndIdx: number;
};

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
