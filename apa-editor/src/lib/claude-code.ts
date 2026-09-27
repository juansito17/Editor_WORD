import { spawn } from 'child_process';
export { CLAUDE_CODE_MODEL_OPTIONS, DEFAULT_CLAUDE_CODE_MODEL, normalizeClaudeCodeModel } from './claudeCodeModels';
export type { ClaudeCodeModelId } from './claudeCodeModels';
import { normalizeClaudeCodeModel } from './claudeCodeModels';


async function* runClaudeProcess(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath: string;
    modelId: string;
    signal?: AbortSignal;
    images?: { data: string; mimeType: string }[];
    includeThoughts?: boolean;
    /** When true, pass --tools "" to block all native claude-code tools, forcing plain-text output */
    blockNativeTools?: boolean;
    /** Contexto textual del historial, usado sólo al iniciar una sesión nueva. */
    history?: { role: 'user' | 'assistant'; content: string }[];
    /**
     * ID de sesión para iniciar una nueva sesión (--session-id).
     * OpenClaw pattern: primer turno usa sessionId, turnos siguientes usan resumeSessionId.
     */
    sessionId?: string;
    /**
     * ID de sesión del turno anterior para reanudar (--resume).
     * Si se provee, omite --session-id y usa --resume.
     */
    resumeSessionId?: string;
    /** Callback que recibe el session_id extraído del output del CLI al finalizar. */
    onSessionId?: (sessionId: string) => void;
}): AsyncGenerator<string> {
    const { systemPrompt, prompt, claudeCodePath, modelId, signal, images } = options;
    const blockNativeTools = options.blockNativeTools ?? false;

    // On Windows, very long args can hit the CreateProcess limit (~32767 chars).
    // When the system prompt would push us over the safe threshold, embed it inside
    // the stdin message instead of passing it as a CLI arg.
    const WINDOWS_ARG_SAFE_LIMIT = 20_000;
    const embedSystemPrompt = process.platform === 'win32' && systemPrompt.length > WINDOWS_ARG_SAFE_LIMIT;

    const args: string[] = [];

    if (!embedSystemPrompt) {
        args.push('--system-prompt', systemPrompt);
    }

    if (blockNativeTools) {
        args.push('--tools', '');
    }

    // Manejo de sesión: --resume para turnos existentes, --session-id para turnos nuevos
    // Inspirado en el enfoque de OpenClaw (cli-backends.ts)
    if (options.resumeSessionId) {
        args.push('--resume', options.resumeSessionId);
    } else if (options.sessionId) {
        args.push('--session-id', options.sessionId);
    }

    args.push(
        '--output-format', 'stream-json',
        '--input-format', 'stream-json',
        '--verbose',
        '--max-turns', '1',
        '--model', modelId,
        '-p',
    );

    const historyText = !options.resumeSessionId && options.history?.length
        ? `<conversation_history>\n${JSON.stringify(options.history)}\n</conversation_history>\n\n`
        : '';
    const textContent = embedSystemPrompt
        ? `<system>\n${systemPrompt}\n</system>\n\n${historyText}${prompt}`
        : historyText + prompt;

    let userContent: string | any[];
    if (images && images.length > 0) {
        userContent = [
            ...images.map(img => ({
                type: 'image',
                source: { type: 'base64', media_type: img.mimeType, data: img.data },
            })),
            { type: 'text', text: textContent },
        ];
    } else {
        userContent = textContent;
    }

    // Streaming input accepts SDKUserMessage envelopes, one per NDJSON line.
    // A resumed CLI session already owns its history.
    const inputMessage = {
        type: 'user',
        message: { role: 'user', content: userContent },
        parent_tool_use_id: null,
    };

    // Remove ANTHROPIC_API_KEY so Claude Code manages its own auth
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.ANTHROPIC_API_KEY;

    const proc = spawn(claudeCodePath, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
    });

    const onAbort = () => proc.kill();
    if (signal) {
        if (signal.aborted) {
            proc.kill();
            throw new Error('Claude Code cancelado antes de iniciar.');
        }
        signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stdin.write(JSON.stringify(inputMessage) + '\n');
    proc.stdin.end();

    let stderrOutput = '';
    proc.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });

    let exitResolve: () => void;
    let exitReject: (err: Error) => void;
    const exitPromise = new Promise<void>((resolve, reject) => {
        exitResolve = resolve;
        exitReject = reject;
    });

    proc.on('error', (err) => {
        exitReject(new Error(
            `No se pudo iniciar Claude Code: ${err.message}. ` +
            `Asegúrate de que 'claude' esté instalado y en el PATH, o configura la ruta en Ajustes.`
        ));
    });

    let stdoutSnapshot = '';
    proc.on('close', (code, signal) => {
        if (code === 0 || (code === null && signal)) {
            // code=null + signal means killed by OS signal (e.g. SIGTERM from AbortSignal timeout) — treat as cancellation, not error
            exitResolve();
        } else {
            const errorDetail = stderrOutput || stdoutSnapshot;
            exitReject(new Error(
                `Claude Code terminó con código ${code}.` +
                (errorDetail ? ` output: ${errorDetail.slice(0, 300)}` : '')
            ));
        }
    });

    // Register a rejection handler immediately, even if stdout fails first.
    void exitPromise.catch(() => {});
    let yieldedAnyText = false;
    function* consumeLine(line: string): Generator<string> {
        let msg: any;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'assistant') {
            for (const block of msg.message?.content ?? []) {
                if (block.type === 'text' && block.text) {
                    yieldedAnyText = true;
                    yield block.text;
                } else if (block.type === 'thinking' && block.thinking && options.includeThoughts !== false) {
                    yield `\x00THOUGHT\x00${block.thinking}`;
                }
            }
        } else if (msg.type === 'result') {
            if (msg.is_error || msg.subtype !== 'success') {
                const detail = msg.errors?.join('; ') || msg.result || msg.subtype;
                throw new Error(`Claude Code: ${detail}`);
            }
            const sid = msg.session_id ?? msg.sessionId ?? msg.conversation_id;
            if (sid) options.onSessionId?.(String(sid));
            if (!yieldedAnyText && msg.result) {
                yieldedAnyText = true;
                yield String(msg.result);
            }
        }
    }
    try {
        let buffer = '';
        for await (const chunk of proc.stdout) {
            const chunkStr = chunk.toString();
            stdoutSnapshot = (stdoutSnapshot + chunkStr).slice(-1000);
            buffer += chunkStr;
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                if (line.trim()) yield* consumeLine(line.trim());
            }
        }
        if (buffer.trim()) yield* consumeLine(buffer.trim());
    } finally {
        signal?.removeEventListener('abort', onAbort);
        // An early consumer exit must not leave the CLI running.
        proc.kill();
    }
    await exitPromise;
}

export async function* streamClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
    images?: { data: string; mimeType: string }[];
    includeThoughts?: boolean;
    blockNativeTools?: boolean;
    history?: { role: 'user' | 'assistant'; content: string }[];
    sessionId?: string;
    resumeSessionId?: string;
    onSessionId?: (sessionId: string) => void;
}): AsyncGenerator<string> {
    yield* runClaudeProcess({
        systemPrompt: options.systemPrompt,
        prompt: options.prompt,
        claudeCodePath: options.claudeCodePath?.trim() || 'claude',
        modelId: normalizeClaudeCodeModel(options.modelId),
        signal: options.signal,
        images: options.images,
        includeThoughts: options.includeThoughts,
        blockNativeTools: options.blockNativeTools ?? true,
        history: options.history,
        sessionId: options.sessionId,
        resumeSessionId: options.resumeSessionId,
        onSessionId: options.onSessionId,
    });
}

export async function invokeClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
    blockNativeTools?: boolean;
}): Promise<string> {
    let result = '';
    for await (const chunk of streamClaudeCode(options)) {
        result += chunk;
    }
    return result;
}
