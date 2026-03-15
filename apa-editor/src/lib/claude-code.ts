import { spawn } from 'child_process';
import os from 'os';
import fs from 'fs';
import path from 'path';
export { CLAUDE_CODE_MODEL_OPTIONS, DEFAULT_CLAUDE_CODE_MODEL } from './claudeCodeModels';
export type { ClaudeCodeModelId } from './claudeCodeModels';
import { DEFAULT_CLAUDE_CODE_MODEL } from './claudeCodeModels';

async function* runClaudeProcess(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath: string;
    modelId: string;
    signal?: AbortSignal;
}): AsyncGenerator<string> {
    const { systemPrompt, prompt, claudeCodePath, modelId, signal } = options;

    // Use a temp file for the system prompt on Windows or when it's long
    const useTempFile = process.platform === 'win32' || systemPrompt.length > 4000;
    let tempFile: string | null = null;

    const args: string[] = [];

    if (useTempFile) {
        tempFile = path.join(os.tmpdir(), `claude-sp-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
        fs.writeFileSync(tempFile, systemPrompt, 'utf8');
        args.push('--system-prompt-file', tempFile);
    } else {
        args.push('--system-prompt', systemPrompt);
    }

    args.push(
        '--output-format', 'stream-json',
        '--verbose',
        '--max-turns', '1',
        '--model', modelId,
        '-p',
    );

    const messages = [{ role: 'user', content: prompt }];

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

    proc.on('close', (code) => {
        if (code !== 0) {
            exitReject(new Error(
                `Claude Code terminó con código ${code}.` +
                (stderrOutput ? ` stderr: ${stderrOutput.slice(0, 300)}` : '')
            ));
        } else {
            exitResolve();
        }
    });

    try {
        let buffer = '';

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
                                yield block.text as string;
                            }
                        }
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
        if (tempFile) {
            try { fs.unlinkSync(tempFile); } catch { /* ignore cleanup errors */ }
        }
    }

    await exitPromise;
}

export async function* streamClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
}): AsyncGenerator<string> {
    yield* runClaudeProcess({
        systemPrompt: options.systemPrompt,
        prompt: options.prompt,
        claudeCodePath: options.claudeCodePath?.trim() || 'claude',
        modelId: options.modelId?.trim() || DEFAULT_CLAUDE_CODE_MODEL,
        signal: options.signal,
    });
}

export async function invokeClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
}): Promise<string> {
    let result = '';
    for await (const chunk of streamClaudeCode(options)) {
        result += chunk;
    }
    return result;
}
