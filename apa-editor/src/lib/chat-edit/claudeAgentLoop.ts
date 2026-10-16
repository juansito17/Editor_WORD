import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { warn } from '@/lib/logger';
import type { LLMMessage } from '@/lib/llm';
import { messageImages } from '@/lib/media/messageImages';
import { buildClaudeUserMessage, claudeResultError, formatClaudeHistory, runClaudeQuery } from '@/lib/claude-code';
import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import { ToolDraftTracker, parseToolDraftChunk } from '@/lib/llm/toolDrafts';
import {
    AGENT_MAX_TURNS,
    createDraftSteps,
    createToolRunner,
    createTurnNote,
    createTurnTextStreamer,
    nextEditWarnings,
    type AgentExitReason,
    type AgentLoopResult,
} from './agentLoop';
import { createResearchLedger } from './researchLedger';

/**
 * The agent loop for Claude through the user's subscription. Claude Code runs
 * the loop itself and calls this app's tools natively (an in-process MCP
 * server); this function translates its stream into the same events the other
 * providers produce (deltas, thinking, tool steps, notes), so the chat looks
 * and behaves the same.
 */

const MCP_SERVER_NAME = 'editor';
const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

/** JSON Schema of a declaration as the zod shape the SDK expects. */
export function toolInputShape(parameters: ToolDeclaration['parameters']): Record<string, z.ZodType> {
    try {
        const schema = z.fromJSONSchema(parameters as Parameters<typeof z.fromJSONSchema>[0]);
        if (schema instanceof z.ZodObject) return schema.shape as Record<string, z.ZodType>;
    } catch (err) {
        warn(`[claude-agent] esquema no convertible: ${(err as Error)?.message ?? err}`);
    }
    return {};
}

function claudeCostInfo(model: string, usage: Record<string, any> | undefined) {
    const cacheRead = Number(usage?.cache_read_input_tokens ?? 0);
    const inputTokens = Number(usage?.input_tokens ?? 0) + cacheRead + Number(usage?.cache_creation_input_tokens ?? 0);
    return {
        model,
        inputTokens,
        outputTokens: Number(usage?.output_tokens ?? 0),
        cacheHitTokens: cacheRead,
        billableInputTokens: 0,
        totalCost: 0,
        currency: 'USD',
        billing: 'subscription',
    };
}

export async function runClaudeAgentLoop(params: {
    systemPrompt: string;
    messages: LLMMessage[];
    tools: ToolDeclaration[];
    send: (data: object) => Promise<void>;
    executeTool: (call: ToolCall) => Promise<string>;
    /** Images a tool produced (view_document_images); returned with that tool's result. */
    takeToolImages?: () => Array<{ data: string; mimeType: string }>;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
    images?: { data: string; mimeType: string }[];
    maxTurns?: number;
    effort?: 'low' | 'medium' | 'high';
}): Promise<AgentLoopResult> {
    const send = async (data: object) => {
        try { await params.send(data); } catch { /* progress is best-effort */ }
    };
    let nextStepIndex = 1;
    const allocateStep = () => nextStepIndex++;
    const runTool = createToolRunner({ send, executeTool: params.executeTool, allocateStep });
    // Tool calls Claude is still writing show as running steps until their handler runs.
    const draftSteps = createDraftSteps({ send, allocateStep });
    let drafts = new ToolDraftTracker();
    const flushDrafts = async () => {
        for (const chunk of drafts.take()) {
            const draft = parseToolDraftChunk(chunk);
            if (draft) await draftSteps.update(draft);
        }
    };

    const toolCalls: ToolCall[] = [];
    // Claude Code owns the turns, so the research memo travels with the tool result.
    const researchLedger = createResearchLedger();
    let unresolvedEditWarnings: string[] = [];
    const server = createSdkMcpServer({
        name: MCP_SERVER_NAME,
        alwaysLoad: true,
        tools: params.tools.map(declaration => tool(
            declaration.name,
            declaration.description,
            toolInputShape(declaration.parameters),
            async args => {
                const call: ToolCall = { name: declaration.name, args: (args ?? {}) as Record<string, unknown> };
                toolCalls.push(call);
                const executed = await runTool(call, draftSteps.claim(call));
                unresolvedEditWarnings = nextEditWarnings(unresolvedEditWarnings, executed);
                researchLedger.recordToolCall(call.name, call.args, executed.result, executed.failed);
                const memo = researchLedger.takeMemo();
                const images = (params.takeToolImages?.() ?? []).map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }));
                return { content: [{ type: 'text' as const, text: memo ? `${executed.result}\n\n${memo}` : executed.result }, ...images], isError: executed.failed };
            },
        )),
    });

    const history = params.messages.slice(0, -1);
    const current = params.messages[params.messages.length - 1];
    const message = buildClaudeUserMessage(
        formatClaudeHistory(history) + (current?.content ?? ''),
        [...params.messages.flatMap(messageImages), ...(params.images ?? [])],
    );

    let model = params.modelId ?? 'claude';
    let turns = 0;
    let exitReason: AgentExitReason = 'completed';
    let finalText = '';
    let lastTurnText = '';
    // State of the turn being streamed.
    let streamer = createTurnTextStreamer(send, true);
    let note = createTurnNote({ send, allocateStep, streamer });
    let turnText = '';
    let thought = '';
    let thinkingOpen = false;
    let stopReason: string | null = null;

    for await (const event of runClaudeQuery({
        config: { systemPrompt: params.systemPrompt, claudeCodePath: params.claudeCodePath, modelId: params.modelId, signal: params.signal },
        message,
        options: {
            mcpServers: { [MCP_SERVER_NAME]: server },
            allowedTools: params.tools.map(declaration => `mcp__${MCP_SERVER_NAME}__${declaration.name}`),
            maxTurns: params.maxTurns ?? AGENT_MAX_TURNS,
            ...(params.effort ? { effort: params.effort } : {}),
        },
    })) {
        if (event.type === 'system' && event.subtype === 'init') {
            model = event.model;
            continue;
        }
        if (event.type === 'result') {
            if (event.subtype === 'error_max_turns') {
                exitReason = 'turn_limit';
                finalText = lastTurnText;
            } else {
                const error = claudeResultError(event);
                if (error) throw error;
                finalText = (event.subtype === 'success' ? event.result : '') || lastTurnText;
            }
            await send({ cost_info: claudeCostInfo(model, event.usage as Record<string, any>) });
            continue;
        }
        if (event.type !== 'stream_event' || event.parent_tool_use_id) continue;

        const streamEvent = event.event;
        if (streamEvent.type === 'message_start') {
            await draftSteps.closeUnclaimed();
            drafts = new ToolDraftTracker();
            turns++;
            streamer = createTurnTextStreamer(send, true);
            note = createTurnNote({ send, allocateStep, streamer });
            turnText = '';
            stopReason = null;
        } else if (streamEvent.type === 'content_block_start' && streamEvent.content_block.type === 'tool_use') {
            const name = streamEvent.content_block.name;
            if (name.startsWith(MCP_TOOL_PREFIX)) {
                if (!note.moved) await note.moveToTimeline(turnText);
                drafts.update(String(streamEvent.index), { name: name.slice(MCP_TOOL_PREFIX.length) });
                await flushDrafts();
            }
        } else if (streamEvent.type === 'content_block_start' && streamEvent.content_block.type === 'thinking') {
            thinkingOpen = true;
            thought = '';
        } else if (streamEvent.type === 'content_block_delta') {
            const delta = streamEvent.delta;
            if (delta.type === 'text_delta') {
                turnText += delta.text;
                await streamer.push(delta.text);
            } else if (delta.type === 'input_json_delta') {
                drafts.update(String(streamEvent.index), { args: delta.partial_json });
                await flushDrafts();
            } else if (delta.type === 'thinking_delta' && delta.thinking) {
                // Some models keep the thinking text private and stream empty
                // deltas; the panel opens only when there is text to show.
                if (!thought) await send({ thinking_start: true });
                thought += delta.thinking;
                await send({ thinking_delta: delta.thinking });
            }
        } else if (streamEvent.type === 'content_block_stop' && thinkingOpen) {
            thinkingOpen = false;
            if (thought) await send({ thinking_end: thought });
        } else if (streamEvent.type === 'message_delta') {
            stopReason = streamEvent.delta.stop_reason ?? stopReason;
        } else if (streamEvent.type === 'message_stop') {
            await streamer.finish();
            const text = turnText.trim();
            if (stopReason === 'tool_use') {
                // Prose before the tool calls is a note in the timeline, not the answer.
                await note.moveToTimeline(text);
            } else if (text) {
                lastTurnText = text;
            }
        }
    }

    await draftSteps.closeUnclaimed();

    return {
        text: finalText.trim(),
        toolCalls,
        turns,
        exitReason,
        unresolvedEditWarnings,
        nativeWebSearchCitations: [],
    };
}
