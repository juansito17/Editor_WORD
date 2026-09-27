/** Reads SSE data records, including a final record without a trailing newline. */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let data: string[] = [];
    const consumeLine = (line: string): string | undefined => {
        if (!line) {
            if (!data.length) return undefined;
            const record = data.join('\n');
            data = [];
            return record;
        }
        if (line.startsWith('data:')) {
            // Some compatible servers omit blank separators between complete
            // JSON records. Continue accepting those without breaking multiline SSE.
            let complete = data.join('\n') === '[DONE]';
            if (data.length && !complete) {
                try { JSON.parse(data.join('\n')); complete = true; } catch { /* multiline record */ }
            }
            const previous = complete ? data.join('\n') : undefined;
            if (complete) data = [];
            data.push(line.slice(5).replace(/^ /, ''));
            return previous;
        }
        return undefined;
    };
    try {
        while (true) {
            const { done, value } = await reader.read();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                const record = consumeLine(line.replace(/\r$/, ''));
                if (record !== undefined) yield record;
            }
            if (done) break;
        }
        if (buffer) consumeLine(buffer.replace(/\r$/, ''));
        if (data.length) yield data.join('\n');
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
