import { describe, expect, it } from 'vitest';
import { isPrivateOrReservedIp, resolvePublicHttpUrl } from '../src/lib/networkSecurity';
import { resolveAllowedOllamaBaseUrl } from '../src/lib/llm/providers/ollama';

describe('network security', () => {
    it('recognizes private and reserved IP ranges', () => {
        expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
        expect(isPrivateOrReservedIp('10.0.0.2')).toBe(true);
        expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
        expect(isPrivateOrReservedIp('::1')).toBe(true);
        expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    });

    it('rejects direct private targets before fetching', async () => {
        await expect(resolvePublicHttpUrl('http://127.0.0.1/admin')).rejects.toThrow('Blocked host');
        await expect(resolvePublicHttpUrl('file:///etc/passwd')).rejects.toThrow('Unsupported URL protocol');
    });

    it('allows loopback Ollama and rejects arbitrary internal hosts', () => {
        expect(resolveAllowedOllamaBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434');
        expect(() => resolveAllowedOllamaBaseUrl('http://192.168.1.20:11434')).toThrow('host no permitido');
    });
});
