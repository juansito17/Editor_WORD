import { spawn } from 'child_process';
export { CLAUDE_CODE_MODEL_OPTIONS, DEFAULT_CLAUDE_CODE_MODEL } from './claudeCodeModels';
export type { ClaudeCodeModelId } from './claudeCodeModels';
import { DEFAULT_CLAUDE_CODE_MODEL } from './claudeCodeModels';


async function* runClaudeProcess(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath: string;
    modelId: string;
    signal?: AbortSignal;
    images?: { data: string; mimeType: string }[];
    /** When true, pass --tools "" to block all native claude-code tools, forcing plain-text output */
    blockNativeTools?: boolean;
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
        // --tools "" disables ALL built-in tools, forcing the model to produce plain-text output
        // instead of trying to call native tools (which would require extra turns and cause error_max_turns)
        args.push('--tools', '');
    }

    args.push(
        '--output-format', 'stream-json',
        '--verbose',
        '--max-turns', '1',
        '--model', modelId,
        '-p',
    );

    const textContent = embedSystemPrompt
        ? `<system>\n${systemPrompt}\n</system>\n\n${prompt}`
        : prompt;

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
    const messages = [{ role: 'user', content: userContent }];

    // Remove ANTHROPIC_API_KEY so Claude Code manages its own auth
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.ANTHROPIC_API_KEY;

    const proc = spawn(claudeCodePath, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
    });

    if (signal) {
        if (signal.aborted) {
            proc.kill();
            throw new Error('Claude Code cancelado antes de iniciar.');
        }
        signal.addEventListener('abort', () => proc.kill(), { once: true });
    }

    proc.stdin.write(JSON.stringify(messages));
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

    proc.on('close', (code, signal) => {
        if (code === 0 || (code === null && signal)) {
            // code=null + signal means killed by OS signal (e.g. SIGTERM from AbortSignal timeout) — treat as cancellation, not error
            exitResolve();
        } else {
            exitReject(new Error(
                `Claude Code terminó con código ${code}.` +
                (stderrOutput ? ` stderr: ${stderrOutput.slice(0, 300)}` : '')
            ));
        }
    });

    try {
        let buffer = '';
        let yieldedAnyText = false;

        for await (const chunk of proc.stdout) {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const msg = JSON.parse(trimmed);
                    if (msg.type === 'assistant') {
                        const content: any[] = msg.message?.content ?? [];
                        for (const block of content) {
                            if (block.type === 'text' && block.text) {
                                yieldedAnyText = true;
                                yield block.text as string;
                            }
                            if (block.type === 'thinking' && block.thinking) {
                                yield `\x00THOUGHT\x00${block.thinking}`;
                            }
                        }
                    } else if (msg.type === 'result' && !yieldedAnyText && msg.subtype === 'success' && msg.result) {
                        // Fallback: some response modes put the final text in result.result instead of assistant content
                        yieldedAnyText = true;
                        yield String(msg.result);
                    }
                } catch { /* skip malformed lines */ }
            }
        }

        // Flush remaining buffer
        if (buffer.trim()) {
            try {
                const msg = JSON.parse(buffer.trim());
                if (msg.type === 'assistant') {
                    const content: any[] = msg.message?.content ?? [];
                    for (const block of content) {
                        if (block.type === 'text' && block.text) {
                            yield block.text as string;
                        }
                    }
                }
            } catch { /* skip */ }
        }
    } finally {
        // no-op: nothing to clean up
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
    blockNativeTools?: boolean;
}): AsyncGenerator<string> {
    yield* runClaudeProcess({
        systemPrompt: options.systemPrompt,
        prompt: options.prompt,
        claudeCodePath: options.claudeCodePath?.trim() || 'claude',
        modelId: options.modelId?.trim() || DEFAULT_CLAUDE_CODE_MODEL,
        signal: options.signal,
        images: options.images,
        blockNativeTools: options.blockNativeTools ?? true, // default: always block native tools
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
