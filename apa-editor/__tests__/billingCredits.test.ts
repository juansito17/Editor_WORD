import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { useTestDb } from './helpers/pgliteDb';
import { apiRoute, CREDITS_EXHAUSTED_HEADER, REQUIRES_ACCOUNT_HEADER } from '../src/lib/auth/apiRoute';
import { createLoginSession, upsertUser } from '../src/lib/auth/accounts';
import { currentBillingMeter, runAsOwner } from '../src/lib/auth/owner';
import { addGrant, creditSummary, debitCredit, ensureFreeGrant, freePeriod, MICROS_PER_CREDIT } from '../src/lib/billing/credits';
import { BillingMeter, chargeRawUsage, CreditsExhaustedError, isServerKey, providerUsesServerKey, serverApiKey, StreamCharge } from '../src/lib/billing/meter';
import { addUsage, normalizeUsage, searchFeeMicros, usageCostMicros } from '../src/lib/billing/pricing';
import { createProvider } from '../src/lib/llm/factory';
import { creditGrants, users } from '../src/lib/db/schema';
import type { Db } from '../src/lib/db/client';

const NOW = Date.UTC(2026, 10, 16, 15, 0, 0);

describe('billing: pricing', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('normalizes each provider usage shape, thinking and cache reads included', () => {
        expect(normalizeUsage({ promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300, cachedContentTokenCount: 400 }))
            .toEqual({ inputTokens: 1000, outputTokens: 500, cachedTokens: 400 });
        expect(normalizeUsage({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 10 }))
            .toEqual({ inputTokens: 1010, outputTokens: 50, cachedTokens: 900 });
        expect(normalizeUsage({ prompt_tokens: 70, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 } }))
            .toEqual({ inputTokens: 70, outputTokens: 30, cachedTokens: 20 });
        expect(normalizeUsage(null)).toEqual({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 });
        expect(addUsage({ inputTokens: 1, outputTokens: 2, cachedTokens: 0 }, { inputTokens: 3, outputTokens: 4, cachedTokens: 1 }))
            .toEqual({ inputTokens: 4, outputTokens: 6, cachedTokens: 1 });
    });

    it('prices known models at their rates and unknown ones at the high fallback, never free', () => {
        // gemini-3.5-flash: 1.50 input / 9.00 output per million.
        expect(usageCostMicros('gemini-3.5-flash', { inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 0 })).toBe(2_400_000);
        // Fallback 5 / 25 per million.
        expect(usageCostMicros('modelo-desconocido', { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0 })).toBe(5_000_000);
        expect(usageCostMicros('modelo-desconocido', { inputTokens: 1, outputTokens: 0, cachedTokens: 0 })).toBe(5);
        expect(usageCostMicros('gemini-3.5-flash', { inputTokens: 0, outputTokens: 0, cachedTokens: 0 })).toBe(0);
    });

    it('takes prices from BILLING_MODEL_PRICES, longest prefix first', () => {
        vi.stubEnv('BILLING_MODEL_PRICES', JSON.stringify({ 'gpt-5': { input: 1, output: 10 }, 'gpt-5-mini': { input: 0.25, output: 2, cacheHit: 0.025 } }));
        expect(usageCostMicros('gpt-5-mini-2026', { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 1_000_000 })).toBe(25_000);
        expect(usageCostMicros('gpt-5.2', { inputTokens: 0, outputTokens: 1_000_000, cachedTokens: 0 })).toBe(10_000_000);
    });

    it('charges flat search fees, configurable', () => {
        expect(searchFeeMicros('gemini-grounding')).toBe(35_000);
        vi.stubEnv('BILLING_SERPER_SEARCH_USD', '0.001');
        expect(searchFeeMicros('serper')).toBe(1_000);
    });
});

describe('billing: server keys and providers', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('recognizes server keys, including key lists and numbered Gemini keys', () => {
        vi.stubEnv('GEMINI_API_KEYS', 'srv-a, srv-b');
        vi.stubEnv('GEMINI_API_KEY_3', 'srv-c');
        vi.stubEnv('OPENAI_API_KEY', 'srv-openai');
        expect(isServerKey('srv-b')).toBe(true);
        expect(isServerKey('srv-c')).toBe(true);
        expect(isServerKey(' srv-openai ')).toBe(true);
        expect(isServerKey('user-key')).toBe(false);
        expect(isServerKey('')).toBe(false);
    });

    it('knows which config field holds the user key of each provider', () => {
        vi.stubEnv('OPENAI_API_KEY', 'srv-openai');
        expect(providerUsesServerKey('gemini-api', { apiKey: 'mine' })).toBe(false);
        expect(providerUsesServerKey('gemini-api', {})).toBe(true);
        expect(providerUsesServerKey('openai-api', { apiKey: 'ignored', openaiApiKey: 'mine' })).toBe(false);
        expect(providerUsesServerKey('openai-api', { openaiApiKey: 'srv-openai' })).toBe(true);
        expect(providerUsesServerKey('anthropic-api', { anthropicApiKey: '' })).toBe(true);
        expect(providerUsesServerKey('ollama', {})).toBe(false);
    });

    it('personal edition: server keys are read as before, without a meter', () => {
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        expect(serverApiKey('GEMINI_API_KEY')).toBe('srv-gemini');
    });

    it('commercial edition: a server key only inside a metered request with credit left', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        expect(serverApiKey('GEMINI_API_KEY')).toBeUndefined();
        expect(runAsOwner('u1', () => serverApiKey('GEMINI_API_KEY'))).toBeUndefined();
        expect(runAsOwner('u1', () => serverApiKey('GEMINI_API_KEY', { free: true }))).toBe('srv-gemini');
        const meter = new BillingMeter('u1', false, 10);
        expect(runAsOwner('u1', () => serverApiKey('GEMINI_API_KEY'), { billing: meter })).toBe('srv-gemini');
        meter.remainingMicros = 0;
        expect(() => runAsOwner('u1', () => serverApiKey('GEMINI_API_KEY'), { billing: meter })).toThrow(CreditsExhaustedError);
        expect(runAsOwner('u1', () => serverApiKey('DEEPSEEK_API_KEY'), { billing: meter })).toBeUndefined();
    });

    it('a stream without reported usage is charged its estimated input', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        const meter = new BillingMeter('u1', false, 1_000_000);
        vi.spyOn(meter, 'charge').mockImplementation(() => {});
        runAsOwner('u1', () => {
            const charge = new StreamCharge('modelo-desconocido', () => 'x'.repeat(4000));
            charge.finish();
            charge.finish();
        }, { billing: meter });
        // 1000 estimated tokens at the 5 USD/M fallback.
        expect(meter.charge).toHaveBeenCalledTimes(1);
        expect(meter.charge).toHaveBeenCalledWith(5_000);
    });
});

describe('billing: credits in the database', () => {
    let db: Db;
    let reset: () => Promise<void>;
    let close: () => Promise<void>;

    beforeAll(async () => {
        ({ db, reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        await close();
    });

    async function account(email = 'ana@example.com') {
        return upsertUser({ subject: `dev:${email}`, email }, NOW);
    }

    it('gives accounts a monthly free grant and guests a daily one, once per period', async () => {
        const user = await account();
        vi.stubEnv('ACCOUNT_FREE_MONTHLY_CREDITS', '300');
        await ensureFreeGrant(user, NOW);
        await ensureFreeGrant(user, NOW + 1000);
        const summary = await creditSummary(user, NOW);
        expect(summary.remainingMicros).toBe(300 * MICROS_PER_CREDIT);
        expect(summary.grants).toHaveLength(1);
        expect(summary.grants[0]).toMatchObject({ source: 'free', startsAt: Date.UTC(2026, 10, 1), endsAt: Date.UTC(2026, 11, 1) });

        expect(freePeriod(true, NOW)).toMatchObject({ source: 'guest', key: '2026-11-16', endsAt: Date.UTC(2026, 10, 17) });
        vi.stubEnv('ACCOUNT_FREE_MONTHLY_CREDITS', '0');
        const other = await account('sin-credito@example.com');
        expect((await creditSummary(other, NOW)).grants).toHaveLength(0);
    });

    it('debits the grant ending first, and puts what none can cover on the last one', async () => {
        const user = await account();
        vi.stubEnv('ACCOUNT_FREE_MONTHLY_CREDITS', '100');
        await ensureFreeGrant(user, NOW);
        await addGrant({ ownerId: user.id, source: 'purchase', planId: 'mensual', periodKey: 'pay_1', startsAt: NOW - 1000, endsAt: NOW + 30 * 86_400_000, creditMicros: 1_000_000 }, undefined, NOW);

        await debitCredit(user.id, 150_000, NOW);
        let summary = await creditSummary(user, NOW);
        expect(summary.grants.map(g => [g.source, g.usedMicros])).toEqual([['free', 100_000], ['purchase', 50_000]]);
        expect(summary.remainingMicros).toBe(950_000);

        await debitCredit(user.id, 2_000_000, NOW);
        summary = await creditSummary(user, NOW);
        expect(summary.remainingMicros).toBe(0);
        expect(summary.grants[1].usedMicros).toBe(2_050_000);
    });

    it('an AI route spends credit only through the server key, and answers 402 when it runs out', async () => {
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        vi.stubEnv('ACCOUNT_FREE_MONTHLY_CREDITS', '1');
        const user = await account();
        const { token } = await createLoginSession(user.id, NOW);
        const cookie = `apa_session=${token}`;
        let meter: BillingMeter | undefined;
        const route = apiRoute(async () => {
            meter = currentBillingMeter();
            const key = serverApiKey('GEMINI_API_KEY');
            chargeRawUsage('modelo-desconocido', { input_tokens: 400 });
            return Response.json({ key });
        }, { aiRequest: true });

        const first = await route(new Request('https://editor.example/api/x', { headers: { cookie } }));
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual({ key: 'srv-gemini' });
        await meter!.settled();
        // 400 tokens at 5 USD/M = 2000 µUSD, more than the 1000 of the free credit.
        const [grant] = await db.select().from(creditGrants).where(eq(creditGrants.ownerId, user.id));
        expect(grant.usedMicros).toBe(2_000);

        const second = await route(new Request('https://editor.example/api/x', { headers: { cookie } }));
        expect(second.status).toBe(402);
        expect(second.headers.get(CREDITS_EXHAUSTED_HEADER)).toBe('1');
        expect(second.headers.get(REQUIRES_ACCOUNT_HEADER)).toBeNull();
        expect(await second.json()).toMatchObject({ creditsExhausted: true, plans: '/planes' });
    });

    it('a route that is not an AI request never gets a server key', async () => {
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        const user = await account();
        const { token } = await createLoginSession(user.id, NOW);
        const route = apiRoute(async () => Response.json({ key: serverApiKey('GEMINI_API_KEY') ?? null }));
        const response = await route(new Request('https://editor.example/api/x', { headers: { cookie: `apa_session=${token}` } }));
        expect(await response.json()).toEqual({ key: null });
    });

    it('the provider factory charges a Gemini call made with the server key, not one with the user key', async () => {
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        const user = await account();
        await addGrant({ ownerId: user.id, source: 'manual', periodKey: 'test', startsAt: NOW - 1, endsAt: Date.now() + 86_400_000, creditMicros: 10_000_000 }, undefined, NOW);
        const sentKeys: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
            sentKeys.push(String((init.headers as Record<string, string>)['x-goog-api-key']));
            const body = `data: ${JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'hola' }] }, finishReason: 'STOP' }],
                usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 0, thoughtsTokenCount: 0 },
            })}\n\n`;
            return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }));

        const run = async (config: Record<string, unknown>) => {
            const meter = new BillingMeter(user.id, false, 10_000_000);
            const text = await runAsOwner(user.id, () => createProvider('gemini-api', { ...config, fallbackModels: ['gemini-3.5-flash'] }).complete('sistema', [{ role: 'user', content: 'hola' }]), { billing: meter });
            await meter.settled();
            return { text, spent: meter.spentMicros };
        };

        const server = await run({});
        expect(server.text).toBe('hola');
        expect(server.spent).toBe(1_500_000);
        const own = await run({ apiKey: 'clave-del-usuario' });
        expect(own.spent).toBe(0);
        expect(sentKeys).toEqual(['srv-gemini', 'clave-del-usuario']);
        const summary = await creditSummary({ id: user.id, isGuest: false }, Date.now());
        expect(summary.usedMicros).toBe(1_500_000);
    });

    it('guests run out of the daily credit with an invitation to sign in', async () => {
        vi.stubEnv('GEMINI_API_KEY', 'srv-gemini');
        vi.stubEnv('GUEST_AI_DAILY_CREDITS', '0');
        const route = apiRoute(async () => Response.json({ key: serverApiKey('GEMINI_API_KEY') }), { aiRequest: true });
        const response = await route(new Request('https://editor.example/api/x', { headers: { cookie: `apa_guest=${'c'.repeat(64)}` } }));
        expect(response.status).toBe(402);
        expect(response.headers.get(REQUIRES_ACCOUNT_HEADER)).toBe('1');
        expect(await response.json()).toMatchObject({ creditsExhausted: true, requiresAccount: true });
        expect((await db.select().from(users)).every(row => row.isGuest)).toBe(true);
    });
});
