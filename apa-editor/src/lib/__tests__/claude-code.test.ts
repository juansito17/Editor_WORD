/**
 * Tests para claude-code.ts
 * Verifica que el payload stdin y los args del CLI son correctos.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';

// ── Helpers para crear mocks del proceso ─────────────────────────────────────

function makeStdin() {
    const written: string[] = [];
    const stream = new Writable({
        write(chunk, _enc, cb) { written.push(chunk.toString()); cb(); },
    });
    return Object.assign(stream, { written });
}

function makeProcess(outputLines: string[]) {
    const stdin = makeStdin();
    const stdout = Readable.from(
        (async function* () {
            for (const line of outputLines) yield line + '\n';
        })(),
    );
    const stderr = Readable.from([]);
    const proc = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: vi.fn(), pid: 1 });
    // Emitir 'close' después de que stdout termine
    stdout.on('end', () => setTimeout(() => proc.emit('close', 0, null), 0));
    return proc;
}

// ── Mock de child_process ─────────────────────────────────────────────────────

const mockProcesses: ReturnType<typeof makeProcess>[] = [];

vi.mock('node:child_process', () => ({
    spawn: vi.fn((..._args: any[]) => {
        const proc = mockProcesses.shift()!;
        return proc;
    }),
}));

import { spawn } from 'node:child_process';

// ── Helpers de líneas CLI ─────────────────────────────────────────────────────

function cliLines(text: string, sessionId = 'session-test-123') {
    return [
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
        JSON.stringify({ type: 'result', subtype: 'success', session_id: sessionId, result: text }),
    ];
}

// ── Tests: payload stdin ──────────────────────────────────────────────────────

describe('claude-code — payload stdin', () => {
    beforeEach(() => { vi.clearAllMocks(); mockProcesses.length = 0; });

    it('envía un único mensaje user sin historial', async () => {
        const proc = makeProcess(cliLines('resp'));
        mockProcesses.push(proc);

        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({ systemPrompt: 'sys', prompt: 'hola', claudeCodePath: 'claude' })) { /* consumir */ }

        const written = (proc.stdin as any).written.join('');
        const payload = JSON.parse(written);
        expect(payload.type).toBe('user');
        expect(payload.message.role).toBe('user');
        expect(payload.message.content).toBe('hola');
        expect(written.endsWith('\n')).toBe(true);
    });

    it('incluye historial previo cuando se proporciona', async () => {
        const proc = makeProcess(cliLines('resp'));
        mockProcesses.push(proc);

        const { streamClaudeCode } = await import('@/lib/claude-code');
        const history = [
            { role: 'user' as const, content: 'primer mensaje' },
            { role: 'assistant' as const, content: 'primera respuesta' },
        ];

        for await (const _ of streamClaudeCode({
            systemPrompt: 'sys', prompt: 'segundo', claudeCodePath: 'claude', history,
        })) { /* consumir */ }

        const written = (proc.stdin as any).written.join('');
        const payload = JSON.parse(written);
        expect(payload.message.role).toBe('user');
        expect(payload.message.content).toContain(JSON.stringify(history));
        expect(payload.message.content).toContain('segundo');
    });

    it('envía imágenes dentro del sobre de entrada del CLI', async () => {
        const proc = makeProcess(cliLines('resp'));
        mockProcesses.push(proc);
        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({ systemPrompt: 'sys', prompt: 'describe', images: [{ data: 'ZmFrZQ==', mimeType: 'image/png' }] })) { /* consumir */ }
        const payload = JSON.parse((proc.stdin as any).written.join(''));
        expect(payload.message.content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZQ==' } });
    });

    it('propaga errores estructurados del resultado', async () => {
        mockProcesses.push(makeProcess([JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['turn limit'] })]));
        const { streamClaudeCode } = await import('@/lib/claude-code');
        const consume = async () => { for await (const _ of streamClaudeCode({ systemPrompt: 'sys', prompt: 'test' })) { /* consumir */ } };
        await expect(consume()).rejects.toThrow('turn limit');
    });
});

// ── Tests: flags del CLI ──────────────────────────────────────────────────────

describe('claude-code — flags del CLI', () => {
    beforeEach(() => { vi.clearAllMocks(); mockProcesses.length = 0; });

    it('usa --output-format stream-json', async () => {
        mockProcesses.push(makeProcess(cliLines('ok')));
        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({ systemPrompt: 'sys', prompt: 'test', claudeCodePath: 'claude' })) { /* consumir */ }

        const args = vi.mocked(spawn).mock.calls[0][1] as string[];
        expect(args).toContain('--output-format');
        expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
        expect(args[args.indexOf('--input-format') + 1]).toBe('stream-json');
    });

    it('usa --session-id en sesión nueva', async () => {
        mockProcesses.push(makeProcess(cliLines('ok')));
        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({
            systemPrompt: 'sys', prompt: 'hola', claudeCodePath: 'claude', sessionId: 'new-session-abc',
        })) { /* consumir */ }

        const args = vi.mocked(spawn).mock.calls[0][1] as string[];
        expect(args).toContain('--session-id');
        expect(args[args.indexOf('--session-id') + 1]).toBe('new-session-abc');
        expect(args).not.toContain('--resume');
    });

    it('usa --resume para sesión existente', async () => {
        mockProcesses.push(makeProcess(cliLines('ok')));
        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({
            systemPrompt: 'sys', prompt: 'segundo turno', claudeCodePath: 'claude', resumeSessionId: 'session-xyz',
        })) { /* consumir */ }

        const args = vi.mocked(spawn).mock.calls[0][1] as string[];
        expect(args).toContain('--resume');
        expect(args[args.indexOf('--resume') + 1]).toBe('session-xyz');
        expect(args).not.toContain('--session-id');
    });

    it('--resume tiene prioridad sobre --session-id si se pasan ambos', async () => {
        mockProcesses.push(makeProcess(cliLines('ok')));
        const { streamClaudeCode } = await import('@/lib/claude-code');
        for await (const _ of streamClaudeCode({
            systemPrompt: 'sys', prompt: 'test', claudeCodePath: 'claude',
            sessionId: 'new-id', resumeSessionId: 'resume-id',
        })) { /* consumir */ }

        const args = vi.mocked(spawn).mock.calls[0][1] as string[];
        expect(args).toContain('--resume');
        expect(args).not.toContain('--session-id');
    });
});

// ── Tests: extracción de session_id ──────────────────────────────────────────

describe('claude-code — extracción de session_id', () => {
    beforeEach(() => { vi.clearAllMocks(); mockProcesses.length = 0; });

    it('llama onSessionId con el session_id del output', async () => {
        mockProcesses.push(makeProcess(cliLines('respuesta', 'extracted-session-999')));
        const { streamClaudeCode } = await import('@/lib/claude-code');

        let capturedId: string | undefined;
        for await (const _ of streamClaudeCode({
            systemPrompt: 'sys', prompt: 'test', claudeCodePath: 'claude',
            onSessionId: (id) => { capturedId = id; },
        })) { /* consumir */ }

        expect(capturedId).toBe('extracted-session-999');
    });

    it('no lanza error si onSessionId no se provee', async () => {
        mockProcesses.push(makeProcess(cliLines('ok', 'some-session')));
        const { streamClaudeCode } = await import('@/lib/claude-code');

        await expect(async () => {
            for await (const _ of streamClaudeCode({
                systemPrompt: 'sys', prompt: 'test', claudeCodePath: 'claude',
            })) { /* consumir */ }
        }).not.toThrow();
    });
});
