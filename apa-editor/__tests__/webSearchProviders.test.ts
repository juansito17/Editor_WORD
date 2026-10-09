import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('webSearchProviders — sistema de cooldown (AR-2)', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('markProviderCooldown pone un provider en cooldown', async () => {
        const { markProviderCooldown, isProviderInCooldown } = await import('../src/lib/webSearchProviders');

        markProviderCooldown('serper', 60_000);
        expect(isProviderInCooldown('serper')).toBe(true);
    });

    it('isProviderInCooldown retorna false para un provider sin cooldown', async () => {
        const { isProviderInCooldown } = await import('../src/lib/webSearchProviders');

        expect(isProviderInCooldown('brave')).toBe(false);
    });

    it('isProviderInCooldown retorna false después de que expira el cooldown', async () => {
        vi.useFakeTimers();
        const { markProviderCooldown, isProviderInCooldown } = await import('../src/lib/webSearchProviders');

        markProviderCooldown('serper', 1_000);
        expect(isProviderInCooldown('serper')).toBe(true);

        vi.advanceTimersByTime(2_000);
        expect(isProviderInCooldown('serper')).toBe(false);

        vi.useRealTimers();
    });

    it('getAvailableAlternativeProvider omite providers en cooldown', async () => {
        vi.stubEnv('SERPER_API_KEY', 'test-serper-key');
        vi.stubEnv('BRAVE_SEARCH_API_KEY', '');
        const { markProviderCooldown, getAvailableAlternativeProvider } = await import('../src/lib/webSearchProviders');

        markProviderCooldown('serper', 60_000);
        const provider = getAvailableAlternativeProvider();

        expect(provider).toBeNull(); // serper en cooldown, brave sin key
    });

    it('getAvailableAlternativeProvider devuelve un provider disponible que no está en cooldown', async () => {
        vi.stubEnv('SERPER_API_KEY', 'test-serper-key');
        const { getAvailableAlternativeProvider } = await import('../src/lib/webSearchProviders');

        const provider = getAvailableAlternativeProvider();

        expect(provider).not.toBeNull();
        expect(provider!.name).toBe('serper');
    });

    it('searchWithAlternativeProvider marca cooldown en error 429', async () => {
        vi.stubEnv('SERPER_API_KEY', 'test-serper-key');

        // Fetch debe rechazar con un error que tenga .status para que el catch lo detecte
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
            Object.assign(new Error('rate limit exceeded'), { status: 429 }),
        );

        const { searchWithAlternativeProvider, isProviderInCooldown } = await import('../src/lib/webSearchProviders');

        await expect(searchWithAlternativeProvider('test query')).rejects.toThrow();
        expect(isProviderInCooldown('serper')).toBe(true);
    });
});
