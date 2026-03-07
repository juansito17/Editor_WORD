import { afterEach, describe, expect, it } from 'vitest';
import { handleApiError } from '../src/lib/gemini-cli/utils';
import { __resetGeminiCliModelCooldowns, __setGeminiCliModelCooldown, GeminiCliClient } from '../src/lib/gemini-cli/index';

afterEach(() => {
    __resetGeminiCliModelCooldowns();
});

describe('gemini-cli utils', () => {
    it('should preserve retryAfter and requestedModel for rate limit errors', () => {
        const originalError: any = new Error('quota failure');
        originalError.requestedModel = 'gemini-2.5-flash-lite';
        originalError.response = {
            status: 429,
            headers: { 'retry-after': '9' },
            data: {
                error: {
                    message: 'You have exhausted your capacity on this model. Your quota will reset after 10s.',
                    details: [
                        {
                            metadata: {
                                model: 'gemini-3-flash-preview',
                            },
                        },
                    ],
                },
            },
        };

        try {
            handleApiError(originalError);
            throw new Error('handleApiError should have thrown');
        } catch (error: any) {
            expect(error.status).toBe(429);
            expect(error.retryAfter).toBe(10);
            expect(error.requestedModel).toBe('gemini-2.5-flash-lite');
            expect(error.model).toBe('gemini-3-flash-preview');
            expect(error.headers['retry-after']).toBe('9');
        }
    });

    it('should fail fast when all configured Gemini CLI models are cooling down', async () => {
        __setGeminiCliModelCooldown('gemini-3-flash-preview', 15);
        __setGeminiCliModelCooldown('gemini-2.5-flash-lite', 15);
        __setGeminiCliModelCooldown('gemini-2.5-flash', 15);
        __setGeminiCliModelCooldown('gemini-2.5-pro', 15);

        const client = new GeminiCliClient({ apiModelId: 'gemini-3-flash-preview' });

        try {
            for await (const _chunk of client.createMessage('system', [{ role: 'user', content: 'hola' }])) {
                void _chunk;
            }
            throw new Error('createMessage should have thrown');
        } catch (error: any) {
            expect(error.status).toBe(429);
            expect(error.retryAfter).toBeGreaterThan(0);
            expect(String(error.message)).toContain('en enfriamiento');
        }
    });
});