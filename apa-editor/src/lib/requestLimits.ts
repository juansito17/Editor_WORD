export class RequestBodyTooLargeError extends Error {
    constructor(readonly limit: number) {
        super(`Request body exceeds ${limit} bytes`);
        this.name = 'RequestBodyTooLargeError';
    }
}

export async function readJsonBodyWithLimit<T = unknown>(request: Request, maxBytes: number): Promise<T> {
    const declaredLength = Number(request.headers.get('content-length') ?? 0);
    if (declaredLength > maxBytes) throw new RequestBodyTooLargeError(maxBytes);
    if (!request.body) return JSON.parse('') as T;

    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel('size limit exceeded');
                throw new RequestBodyTooLargeError(maxBytes);
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(text) as T;
}
