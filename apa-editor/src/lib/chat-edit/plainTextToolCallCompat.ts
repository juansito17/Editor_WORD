import { jsonrepair } from 'jsonrepair';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';
import { normalizePlannedCalls, filterToolCallsByDeclaredSchema } from '@/lib/chat-edit/plannerToolDeclarations';
import { parseTextToolCalls } from '@/lib/chat-edit/textModeToolCalls';

type ParsedPlainTextToolCall = {
    call: ToolCall;
    start: number;
    end: number;
};

function parseJsonObject(raw: string): Record<string, unknown> | null {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
    } catch {
        try {
            const repaired = JSON.parse(jsonrepair(trimmed));
            return repaired && typeof repaired === 'object' && !Array.isArray(repaired)
                ? repaired as Record<string, unknown>
                : null;
        } catch {
            return null;
        }
    }
}

function findBalancedJsonObjectEnd(text: string, start: number): number {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === '\\') {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === '{') {
            depth++;
            continue;
        }
        if (char === '}') {
            depth--;
            if (depth === 0) return index + 1;
        }
    }
    return -1;
}

function parseBracketCall(text: string, cursor: number, allowedNames: Set<string>): ParsedPlainTextToolCall | null {
    const open = /^\[(?:tool:)?([A-Za-z0-9_-]+)\]\s*/.exec(text.slice(cursor));
    const name = open?.[1];
    if (!open || !name || !allowedNames.has(name)) return null;
    const jsonStart = cursor + open[0].length;
    const jsonEnd = findBalancedJsonObjectEnd(text, jsonStart);
    if (jsonEnd < 0) return null;
    const closePattern = new RegExp(`^\\s*(?:\\[/${name}\\]|\\[END_TOOL_REQUEST\\])?`, 'i');
    const close = closePattern.exec(text.slice(jsonEnd));
    const args = parseJsonObject(text.slice(jsonStart, jsonEnd));
    if (!args) return null;
    return {
        call: { name, args },
        start: cursor,
        end: jsonEnd + (close?.[0].length ?? 0),
    };
}

function parseXmlishCall(text: string, cursor: number, allowedNames: Set<string>): ParsedPlainTextToolCall | null {
    const open = /^<function=([A-Za-z0-9_.:-]{1,120})>\s*/i.exec(text.slice(cursor));
    const name = open?.[1];
    if (!open || !name || !allowedNames.has(name)) return null;
    let scan = cursor + open[0].length;
    const args: Record<string, unknown> = {};
    let parameterCount = 0;

    while (scan < text.length) {
        const leadingWhitespace = /^\s*/.exec(text.slice(scan))?.[0] ?? '';
        scan += leadingWhitespace.length;
        const paramOpen = /^<parameter=([A-Za-z0-9_.:-]{1,120})>/i.exec(text.slice(scan));
        if (!paramOpen?.[1]) break;
        const key = paramOpen[1];
        const valueStart = scan + paramOpen[0].length;
        const closeIndex = text.slice(valueStart).toLowerCase().indexOf('</parameter>');
        if (closeIndex < 0) return null;
        let value = text.slice(valueStart, valueStart + closeIndex);
        value = value.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        args[key] = value;
        scan = valueStart + closeIndex + '</parameter>'.length;
        parameterCount++;
    }

    if (parameterCount === 0) return null;
    const afterParameters = /^\s*/.exec(text.slice(scan))?.[0] ?? '';
    scan += afterParameters.length;
    const close = /^<\/function>/i.exec(text.slice(scan));
    if (!close) return null;
    return {
        call: { name, args },
        start: cursor,
        end: scan + close[0].length,
    };
}

function parseStandaloneCalls(text: string, declarations: ToolDeclaration[]): ToolCall[] | null {
    const allowedNames = new Set(declarations.map(tool => tool.name));
    const calls: ToolCall[] = [];
    let cursor = 0;

    while (cursor < text.length) {
        const whitespace = /^\s*/.exec(text.slice(cursor))?.[0] ?? '';
        cursor += whitespace.length;
        if (cursor >= text.length) break;

        const parsed = parseBracketCall(text, cursor, allowedNames)
            ?? parseXmlishCall(text, cursor, allowedNames);
        if (!parsed) return null;
        calls.push(parsed.call);
        cursor = parsed.end;
    }

    return calls.length > 0 ? calls : null;
}

export function promotePlainTextToolCalls(text: string, declarations: ToolDeclaration[]): {
    calls: ToolCall[];
    remaining: string;
} | null {
    const markerParsed = parseTextToolCalls(text);
    const rawCalls = markerParsed.calls.length > 0
        ? markerParsed.calls
        : parseStandaloneCalls(text, declarations);
    if (!rawCalls || rawCalls.length === 0) return null;

    const normalized = normalizePlannedCalls(rawCalls);
    const valid = filterToolCallsByDeclaredSchema(normalized, declarations);
    if (!valid || valid.length === 0) return null;

    const remaining = markerParsed.calls.length > 0 ? markerParsed.remaining : '';
    if (remaining.trim()) return null;
    return { calls: valid, remaining };
}
