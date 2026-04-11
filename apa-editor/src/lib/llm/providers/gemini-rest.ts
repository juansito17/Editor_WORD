import type { LLMMessage, LLMProvider, LLMStreamOptions, GeminiRestModelId } from '../types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS, collectStream } from '../types';

export class GeminiRestProvider implements LLMProvider {
    constructor(
        private readonly apiKey?: string,
        private readonly fallbackModels: GeminiRestModelId[] = [...DEFAULT_GEMINI_REST_FALLBACK_MODELS],
    ) {}

    /** Convierte LLMMessage[] al formato de contents de Gemini REST. */
    private buildContents(
        messages: LLMMessage[],
        images?: { data: string; mimeType: string }[],
    ): any[] {
        const contents: any[] = messages.map((m, i) => {
            // Gemini usa 'model' para el rol assistant
            const role = m.role === 'assistant' ? 'model' : 'user';
            const parts: any[] = [];
            // Imágenes solo en el último mensaje de usuario
            if (i === messages.length - 1 && m.role === 'user' && images?.length) {
                for (const img of images) {
                    parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
                }
            }
            parts.push({ text: m.content });
            return { role, parts };
        });

        // Gemini requiere que el primer mensaje sea 'user' y que los roles alternen
        // Si el primer mensaje es 'model' (resumen), lo convertimos a 'user'
        if (contents.length > 0 && contents[0].role === 'model') {
            contents[0] = { ...contents[0], role: 'user' };
        }

        return contents;
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const apiKey = this.apiKey?.trim() || process.env.GEMINI_API_KEY;
        if (!apiKey) throw new Error('GEMINI_API_KEY no configurada. Añade una API key en Configuración.');

        const contents = this.buildContents(messages, options?.images);

        let lastErr: any;
        let retryCount = 0;

        for (const model of this.fallbackModels) {
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${apiKey}&alt=sse`;
            const supportsThinkingBudget = model !== 'gemma-4-31b-it';

            const res = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    systemInstruction: { parts: [{ text: system }] },
                    contents,
                    generationConfig: {
                        temperature: 0.3,
                        maxOutputTokens: 32768,
                        ...(supportsThinkingBudget && options?.thinkingBudget && options.thinkingBudget > 0
                            ? { thinkingConfig: { thinkingBudget: options.thinkingBudget, includeThoughts: true } }
                            : {}),
                    },
                }),
                signal: options?.signal ?? AbortSignal.timeout(120_000),
            });

            if (!res.ok || !res.body) {
                const detail = await res.text().catch(() => '');
                let errMsg = `Gemini API error ${res.status} (${model})`;
                try {
                    const errJson = JSON.parse(detail);
                    errMsg = errJson?.error?.message ?? errMsg;
                } catch { /* usar mensaje genérico */ }
                const err: any = new Error(errMsg);
                err.status = res.status;
                if (res.status === 503 || res.status === 429) {
                    lastErr = err;
                    const backoffMs = Math.min(1000 * Math.pow(2, retryCount), 8000);
                    retryCount++;
                    await new Promise(r => setTimeout(r, backoffMs));
                    continue;
                }
                throw err;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    const lines = buf.split('\n');
                    buf = lines.pop() ?? '';

                    for (const line of lines) {
                        if (!line.startsWith('data: ')) continue;
                        const json = line.slice(6).trim();
                        if (json === '[DONE]') return;
                        try {
                            const chunk = JSON.parse(json);
                            const chunkParts: any[] = chunk.candidates?.[0]?.content?.parts ?? [];
                            for (const p of chunkParts) {
                                if (!p.text) continue;
                                yield p.thought ? `\x00THOUGHT\x00${p.text}` : p.text;
                            }
                        } catch { /* skip malformed chunk */ }
                    }
                }
            } finally {
                reader.releaseLock();
            }
            return;
        }

        throw lastErr ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const geminiRestDefinition = {
    id: 'gemini-api' as const,
    label: 'Gemini API',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        fallbackModels: Array.isArray(body.fallbackModels) ? body.fallbackModels : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new GeminiRestProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.fallbackModels) ? config.fallbackModels as GeminiRestModelId[] : undefined,
    ),
};
