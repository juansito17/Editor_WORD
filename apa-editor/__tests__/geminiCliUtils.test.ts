import { afterEach, describe, expect, it } from 'vitest';
import { getModel, handleApiError, withRetry } from '../src/lib/gemini-cli/utils';
import { __resetGeminiCliModelCooldowns, __setGeminiCliModelCooldown, GeminiCliClient } from '../src/lib/gemini-cli/index';
import { buildGeminiThinkingConfig } from '../src/lib/llm/providers/gemini-rest';

afterEach(() => {
    __resetGeminiCliModelCooldowns();
});

describe('gemini-cli utils', () => {
    it('uses supported thinking levels for current Flash and Pro models', () => {
        expect(buildGeminiThinkingConfig('gemini-3.8-flash', 8192)).toEqual({ thinkingLevel: 'MEDIUM', includeThoughts: true });
        expect(buildGeminiThinkingConfig('gemini-3.1-pro-preview', 8192)).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
    });
    it('preserves current model IDs and uses the target thinking capabilities for aliases', () => {
        expect(getModel('gemini-3.8-flash').id).toBe('gemini-3.8-flash');
        expect(getModel('gemini-3-flash-preview').id).toBe('gemini-3-flash-preview');
        expect(getModel('pro').id).toBe('gemini-3.1-pro-preview');
        expect(getModel('pro').info.thinkingConfig?.supportsThinkingLevel).toBe(true);
        expect(getModel('gemini-2.5-flash-lite').id).toBe('gemini-2.5-flash-lite');
    });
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
        __setGeminiCliModelCooldown('gemini-3.5-flash', 15);
        __setGeminiCliModelCooldown('gemini-2.5-flash-lite', 15);
        __setGeminiCliModelCooldown('gemini-2.5-flash', 15);
        __setGeminiCliModelCooldown('gemini-2.5-pro', 15);

        const client = new GeminiCliClient({ apiModelId: 'gemini-3.5-flash' });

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

    it('should parse RetryInfo retryDelay for 503 responses', () => {
        const originalError: any = new Error('service unavailable');
        originalError.response = {
            status: 503,
            headers: {},
            data: {
                error: {
                    message: 'Service temporarily unavailable',
                    details: [
                        {
                            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
                            retryDelay: '42s',
                        },
                    ],
                },
            },
        };

        try {
            handleApiError(originalError);
            throw new Error('handleApiError should have thrown');
        } catch (error: any) {
            expect(error.status).toBe(503);
            expect(error.retryAfter).toBe(42);
        }
    });

    it('should skip retries on rate limit when configured', async () => {
        let attempts = 0;
        const failingGenerator = () => (async function* () {
            attempts += 1;
            const err: any = new Error('Rate limit');
            err.status = 429;
            throw err;
            yield 'never';
        })();

        try {
            for await (const _chunk of withRetry(failingGenerator, { maxRetries: 3, skipRateLimitRetries: true })) {
                void _chunk;
            }
            throw new Error('withRetry should have thrown');
        } catch (error: any) {
            expect(error.status).toBe(429);
            expect(attempts).toBe(1);
        }
    });
});
