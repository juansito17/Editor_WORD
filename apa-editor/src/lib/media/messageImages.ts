import type { LLMMessage, LLMStreamOptions } from '@/lib/llm/types';
export function messageImages(message: LLMMessage): Array<{ data: string; mimeType: string }> {
    return (message.attachments ?? []).flatMap(item => item.kind === 'image' && item.data ? [{ data: item.data, mimeType: item.mimeType }] : []);
}
export function attachLegacyImages(messages: LLMMessage[], images?: LLMStreamOptions['images']): LLMMessage[] {
    if (!images?.length) return messages;
    const index = messages.findLastIndex(message => message.role === 'user' && !message.parts?.some(part => !!(part as { functionResponse?: unknown }).functionResponse));
    return messages.map((message, i) => i !== index ? message : { ...message, attachments: [
        ...(message.attachments ?? []), ...images.map((image, n) => ({ ...image, kind: 'image' as const, id: '', name: `imagen-${n}`, size: 0 })),
    ] });
}
