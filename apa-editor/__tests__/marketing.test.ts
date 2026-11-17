import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { useTestDb } from './helpers/pgliteDb';
import { upsertUser } from '../src/lib/auth/accounts';
import { safeReturnPath } from '../src/lib/auth/cookies';
import { applyTransaction } from '../src/lib/billing/payments';
import { findPlan } from '../src/lib/billing/plans';
import { billingPayments, conversionEvents } from '../src/lib/db/schema';
import { editorPath } from '../src/lib/edition';
import { operatorInfo } from '../src/lib/legal';
import { attributionCookieName, attributionFromUrl, encodeAttribution, parseAttribution } from '../src/lib/marketing/attribution';
import { adsMeasurementAllowed } from '../src/lib/marketing/consent';
import {
    adoptGuestConversions, deliverAdsEvent, formatFunnelReport, funnelReport, MAX_ADS_ATTEMPTS, recordCheckout,
    recordFirstExport, recordPurchase, recordSignUp, retryAdsEvents,
} from '../src/lib/marketing/conversions';
import { CAPI_ENDPOINT, CAPI_MAX_AGE_MS, capiEvent, CapiError, sendCapiEvents, type ConversionRecord } from '../src/lib/marketing/openaiAds';
import { proxy } from '../src/proxy';
import { commercialRewrites } from '../src/lib/marketing/routes';
import robots from '../src/app/robots';
import sitemap from '../src/app/sitemap';
import { findSample, SAMPLE_DOCUMENTS } from '../src/app/editor/sampleDocuments';
import { linkForComputer } from '../src/app/shareLink';
import type { Db } from '../src/lib/db/client';

function commercial() {
    vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
}

function withAds() {
    vi.stubEnv('NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID', 'pixel-123');
    vi.stubEnv('OPENAI_ADS_CAPI_KEY', 'capi-key');
    vi.stubEnv('APP_BASE_URL', 'https://editor.example.com');
}

function browserRequest(cookies: Record<string, string> = {}): Request {
    const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');
    return new Request('http://127.0.0.1:3000/api/x', { headers: cookie ? { cookie } : {} });
}

const AD_VISIT = { utm_source: 'chatgpt', utm_campaign: 'apa-noviembre', oppref: 'opp_abc', landing: '/apa', at: 1 };

describe('attribution', () => {
    it('reads UTM parameters and the ChatGPT click id from the landing URL', () => {
        const attribution = attributionFromUrl(new URL('https://x.test/apa?utm_source=chatgpt&utm_campaign=apa&oppref=opp%2Babc&otro=1'), 5);
        expect(attribution).toEqual({ utm_source: 'chatgpt', utm_campaign: 'apa', oppref: 'opp+abc', landing: '/apa', at: 5 });
        expect(attributionFromUrl(new URL('https://x.test/apa?ref=foo'))).toBeNull();
        expect(attributionFromUrl(new URL(`https://x.test/?utm_source=${'a'.repeat(200)}`))).toBeNull();
        expect(attributionFromUrl(new URL('https://x.test/?utm_source=a%0Ab'))).toBeNull();
    });

    it('round-trips through the cookie and drops anything malformed', () => {
        const attribution = attributionFromUrl(new URL('https://x.test/srs?utm_source=google&oppref=o1'), 9)!;
        expect(parseAttribution(encodeAttribution(attribution))).toEqual(attribution);
        expect(parseAttribution('no json')).toBeNull();
        expect(parseAttribution(JSON.stringify({ at: 1 }))).toBeNull();
        expect(parseAttribution(JSON.stringify({ at: 'x', utm_source: 'a' }))).toBeNull();
        expect(parseAttribution(JSON.stringify({ at: 1, utm_source: 'a', landing: 'https://evil', extra: 'x' }))).toEqual({ at: 1, utm_source: 'a' });
    });

    it('shares nothing with the ad platform without consent, unless configured as implicit', () => {
        expect(adsMeasurementAllowed('granted', undefined)).toBe(true);
        expect(adsMeasurementAllowed(null, undefined)).toBe(false);
        expect(adsMeasurementAllowed(null, 'implicit')).toBe(true);
        expect(adsMeasurementAllowed('denied', 'implicit')).toBe(false);
    });
});

describe('commercial routes', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('serves the landing page at / and the editor at /editor', () => {
        expect(commercialRewrites('personal').beforeFiles).toEqual([]);
        expect(commercialRewrites('commercial').beforeFiles).toEqual([{ source: '/', destination: '/inicio' }, { source: '/editor', destination: '/' }]);
    });

    it('remembers where an ad visitor came from', () => {
        commercial();
        const landing = proxy(new NextRequest('http://localhost:3000/?utm_source=chatgpt&oppref=opp1'));
        // Routing is next.config.ts's: the proxy never rewrites (Next would run it again on the new path).
        expect(landing.headers.get('x-middleware-rewrite')).toBeNull();
        const cookies = landing.headers.getSetCookie();
        expect(cookies.some(cookie => cookie.startsWith('apa_guest='))).toBe(true);
        const attribution = cookies.find(cookie => cookie.startsWith('apa_attr='))!;
        expect(parseAttribution(decodeURIComponent(attribution.split(';')[0].slice('apa_attr='.length)))).toMatchObject({ utm_source: 'chatgpt', oppref: 'opp1', landing: '/' });

        const editor = proxy(new NextRequest('http://localhost:3000/editor?ejemplo=apa'));
        expect(editor.headers.getSetCookie().some(cookie => cookie.startsWith('apa_attr='))).toBe(false);
        expect(editor.headers.getSetCookie().some(cookie => cookie.startsWith('apa_guest='))).toBe(true);

        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'personal');
        expect(proxy(new NextRequest('http://localhost:3000/?utm_source=x')).headers.getSetCookie()).toEqual([]);
    });

    it('returns to the editor after signing in', () => {
        expect(editorPath()).toBe('/');
        expect(safeReturnPath(null)).toBe('/');
        commercial();
        expect(editorPath()).toBe('/editor');
        expect(safeReturnPath(null)).toBe('/editor');
        expect(safeReturnPath('//evil.example')).toBe('/editor');
        expect(safeReturnPath('/planes')).toBe('/planes');
    });

    it('lists only the public pages for search engines', () => {
        expect(robots().rules).toEqual({ userAgent: '*', disallow: '/' });
        expect(sitemap()).toEqual([]);
        commercial();
        vi.stubEnv('APP_BASE_URL', 'https://editor.example.com/');
        const rules = robots();
        expect(rules.sitemap).toBe('https://editor.example.com/sitemap.xml');
        expect((rules.rules as { disallow: string[] }).disallow).toEqual(expect.arrayContaining(['/editor', '/api/', '/planes']));
        const urls = sitemap().map(entry => entry.url);
        expect(urls).toContain('https://editor.example.com');
        expect(urls).toContain('https://editor.example.com/srs');
        expect(urls.some(url => url.endsWith('/editor') || url.endsWith('/planes'))).toBe(false);
    });

    it('shows placeholders until the operator data is configured', () => {
        expect(operatorInfo()).toMatchObject({ name: '[Nombre del responsable]', complete: false });
        for (const name of ['LEGAL_OPERATOR_NAME', 'LEGAL_OPERATOR_ID', 'LEGAL_OPERATOR_ADDRESS', 'LEGAL_OPERATOR_CITY', 'CONTACT_EMAIL']) vi.stubEnv(name, 'x');
        expect(operatorInfo().complete).toBe(true);
    });
});

describe('sample documents and links for the computer', () => {
    it('opens only known samples, each small enough for one Auto-Estructurar part', () => {
        expect(findSample('srs')?.format).toBe('ieee830');
        expect(findSample('toString')).toBeNull();
        expect(findSample(null)).toBeNull();
        for (const sample of Object.values(SAMPLE_DOCUMENTS)) expect(sample.text.length).toBeLessThan(3500);
    });

    it('carries the ad parameters into the link sent to the computer', () => {
        const from = { origin: 'https://editor.example.com', search: '?utm_source=chatgpt&oppref=o1&otro=1' } as Location;
        expect(linkForComputer('/editor?ejemplo=apa', from)).toBe('https://editor.example.com/editor?ejemplo=apa&utm_source=chatgpt&oppref=o1');
    });
});

describe('Conversions API payloads', () => {
    const base: ConversionRecord = {
        id: 'x', type: 'sign_up', ownerId: 'user-1', occurredAt: 1_773_892_800_000,
        amountInCents: null, currency: null, planId: null, paymentKind: null, attribution: { ...AD_VISIT, obref: 'ob-1' },
    };

    it('maps each conversion to the documented event shape', () => {
        const signUp = capiEvent(base, 'https://e.test');
        expect(signUp).toEqual({
            id: 'x', type: 'registration_completed', data: { type: 'customer_action' }, timestamp_ms: 1_773_892_800_000,
            oppref: 'opp_abc', source_url: 'https://e.test/login', action_source: 'web',
            user: { external_ids_sha256: [createHash('sha256').update('user-1').digest('hex')], obref: 'ob-1' },
        });
        expect(capiEvent({ ...base, type: 'first_export' }, 'https://e.test')).toMatchObject({ type: 'custom', custom_event_name: 'first_docx_export', data: { type: 'custom' } });
        const money = { amountInCents: 1_990_000, currency: 'COP', planId: 'mensual' };
        expect(capiEvent({ ...base, type: 'purchase', paymentKind: 'one_time', ...money }, 'https://e.test')).toMatchObject({
            type: 'order_created', data: { type: 'contents', amount: 1_990_000, currency: 'COP', contents: [{ id: 'mensual', content_type: 'plan', quantity: 1 }] },
        });
        expect(capiEvent({ ...base, type: 'purchase', paymentKind: 'subscription', ...money }, 'https://e.test')).toMatchObject({
            type: 'subscription_created', data: { type: 'plan_enrollment', plan_id: 'mensual', amount: 1_990_000, currency: 'COP' },
        });
        expect(capiEvent({ ...base, type: 'checkout', ...money }, 'https://e.test')).toMatchObject({ type: 'checkout_started', source_url: 'https://e.test/planes' });
        expect(capiEvent({ ...base, attribution: null }, 'https://e.test')).not.toHaveProperty('oppref');
    });

    it('posts to the pixel endpoint with the API key and tells retryable failures apart', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
        const config = { pixelId: 'p 1', apiKey: 'k', validateOnly: true };
        await sendCapiEvents(config, [{ id: 'e' }], fetchMock as unknown as typeof fetch);
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${CAPI_ENDPOINT}?pid=p%201`);
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k');
        expect(JSON.parse(String(init.body))).toEqual({ validate_only: true, events: [{ id: 'e' }] });

        const failing = (status: number) => vi.fn(async () => new Response('bad', { status })) as unknown as typeof fetch;
        await expect(sendCapiEvents(config, [], failing(400))).rejects.toMatchObject({ retryable: false });
        await expect(sendCapiEvents(config, [], failing(503))).rejects.toMatchObject({ retryable: true });
        await expect(sendCapiEvents(config, [], vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch)).rejects.toBeInstanceOf(CapiError);
    });
});

describe('conversion funnel (database)', () => {
    let testDb: { db: Db; reset: () => Promise<void>; close: () => Promise<void> };

    beforeAll(async () => { testDb = await useTestDb(); }, 60_000);
    afterAll(async () => { await testDb.close(); });
    beforeEach(async () => {
        await testDb.reset();
        commercial();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    const events = () => testDb.db.select().from(conversionEvents);

    it('tells a first login apart from the next ones', async () => {
        expect((await upsertUser({ subject: 'g1', email: 'a@example.test' }, 1)).created).toBe(true);
        expect((await upsertUser({ subject: 'g1', email: 'a@example.test' }, 2)).created).toBe(false);
    });

    it('records each conversion once, with the visit it came from', async () => {
        const request = browserRequest({ apa_attr: encodeAttribution(AD_VISIT) });
        await recordSignUp(request, 'user-1', 10);
        await recordSignUp(request, 'user-1', 11);
        await recordFirstExport(request, 'user-1', 12);
        await recordFirstExport(request, 'user-1', 13);
        const rows = await events();
        expect(rows.map(row => [row.id, row.occurredAt, row.adsStatus])).toEqual([['sign_up:user-1', 10, 'off'], ['first_export:user-1', 12, 'off']]);
        expect(rows[0].attribution).toEqual(AD_VISIT);
    });

    it('does nothing in the personal edition', async () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'personal');
        await recordSignUp(browserRequest(), 'user-1');
        expect(await events()).toEqual([]);
    });

    it("moves a guest's trial conversions to the account it signs in to", async () => {
        await recordFirstExport(browserRequest(), 'guest-1', 5);
        await adoptGuestConversions('guest-1', 'user-1');
        expect((await events()).map(row => row.ownerId)).toEqual(['user-1']);
        await recordFirstExport(browserRequest(), 'user-1', 6);
        expect(await events()).toHaveLength(1);
    });

    it('credits an approved payment to the checkout that started it, and a subscription only once', async () => {
        const plan = findPlan('mensual')!;
        const { id: userId } = await upsertUser({ subject: 'g-pay', email: 'pay@example.test' }, 1);
        await recordCheckout(browserRequest({ apa_attr: encodeAttribution(AD_VISIT) }), userId, plan, 'one_time', 20);
        await testDb.db.insert(billingPayments).values({
            reference: 'apa_pay_1', ownerId: userId, planId: 'mensual', kind: 'one_time', amountInCents: plan.priceCop * 100, currency: 'COP',
            credits: plan.credits, days: plan.days, status: 'PENDING', createdAt: 20, updatedAt: 20,
        });
        expect(await applyTransaction({ id: 'tx-1', reference: 'apa_pay_1', status: 'APPROVED', amount_in_cents: plan.priceCop * 100, currency: 'COP' }, 30)).toBe('granted');
        const [purchase] = await testDb.db.select().from(conversionEvents).where(eq(conversionEvents.id, 'purchase:apa_pay_1'));
        expect(purchase).toMatchObject({ ownerId: userId, type: 'purchase', amountInCents: plan.priceCop * 100, currency: 'COP', planId: 'mensual', paymentKind: 'one_time', occurredAt: 30 });
        expect(purchase.attribution).toEqual(AD_VISIT);

        for (const [reference, at] of [['apa_sub_1', 40], ['apa_sub_2', 50]] as const) {
            await testDb.db.insert(billingPayments).values({
                reference, ownerId: userId, planId: 'mensual', kind: 'subscription', subscriptionId: 'sub-1', amountInCents: 100, currency: 'COP',
                credits: 1, days: 30, status: 'APPROVED', createdAt: at, updatedAt: at,
            });
            await recordPurchase(reference, at);
        }
        const subscriptions = (await events()).filter(row => row.id.startsWith('purchase:sub:'));
        expect(subscriptions.map(row => [row.id, row.occurredAt])).toEqual([['purchase:sub:sub-1', 40]]);
    });

    it('reports the funnel by source and campaign', async () => {
        await recordSignUp(browserRequest({ apa_attr: encodeAttribution(AD_VISIT) }), 'u1', 100);
        await recordSignUp(browserRequest({ apa_attr: encodeAttribution({ oppref: 'o2', at: 1 }) }), 'u2', 100);
        await recordSignUp(browserRequest(), 'u3', 100);
        await recordFirstExport(browserRequest({ apa_attr: encodeAttribution(AD_VISIT) }), 'u1', 101);
        await testDb.db.insert(conversionEvents).values({ id: 'purchase:p', ownerId: 'u1', type: 'purchase', occurredAt: 102, amountInCents: 1_990_000, currency: 'COP', attribution: AD_VISIT, adsStatus: 'off' });
        await testDb.db.insert(conversionEvents).values({ id: 'sign_up:old', ownerId: 'u0', type: 'sign_up', occurredAt: 1, attribution: null, adsStatus: 'off' });

        const rows = await funnelReport(50);
        expect(rows).toEqual([
            { source: 'chatgpt', campaign: 'apa-noviembre', signUps: 1, firstExports: 1, checkouts: 0, purchases: 1, revenueCop: 19_900 },
            { source: '(directo)', campaign: '', signUps: 1, firstExports: 0, checkouts: 0, purchases: 0, revenueCop: 0 },
            { source: 'chatgpt', campaign: '', signUps: 1, firstExports: 0, checkouts: 0, purchases: 0, revenueCop: 0 },
        ]);
        const text = formatFunnelReport(rows, 30);
        expect(text).toContain('Embudo de los últimos 30 días');
        expect(text).toMatch(/Total\s+3\s+1\s+0\s+1\s+19\.900/);
    });

    describe('with ChatGPT ads configured', () => {
        beforeEach(() => withAds());

        it('sends a consented conversion and keeps the outcome', async () => {
            const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
            vi.stubGlobal('fetch', fetchMock);
            // APP_BASE_URL is https here: the attribution cookie carries the __Host- prefix.
            await recordSignUp(browserRequest({ [attributionCookieName()]: encodeAttribution(AD_VISIT), apa_ads_consent: 'granted', __obref: 'ob-9' }), 'user-1', Date.now());
            await vi.waitFor(async () => expect((await events())[0].adsStatus).toBe('sent'));
            const body = JSON.parse(String(fetchMock.mock.calls[0][1]!.body));
            expect(body.events[0]).toMatchObject({ id: 'sign_up:user-1', type: 'registration_completed', oppref: 'opp_abc', source_url: 'https://editor.example.com/login', user: { obref: 'ob-9' } });
        });

        it('keeps a conversion without consent to itself', async () => {
            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);
            await recordSignUp(browserRequest({ apa_ads_consent: 'denied', __obref: 'ob-9' }), 'user-1');
            await recordSignUp(browserRequest(), 'user-2');
            expect((await events()).map(row => row.adsStatus)).toEqual(['not_allowed', 'not_allowed']);
            expect((await events())[0].attribution).toBeNull();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('retries failed sends while OpenAI still accepts them', async () => {
            const now = Date.now();
            vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
            await recordSignUp(browserRequest({ apa_ads_consent: 'granted' }), 'user-1', now);
            await vi.waitFor(async () => expect((await events())[0]).toMatchObject({ adsStatus: 'failed', adsAttempts: 1, adsError: 'HTTP 503: busy' }));

            vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
            expect(await retryAdsEvents(now + 60_000)).toEqual({ sent: 1, failed: 0 });
            expect((await events())[0]).toMatchObject({ adsStatus: 'sent', adsAttempts: 2, adsError: null });

            await testDb.db.insert(conversionEvents).values({ id: 'old', ownerId: 'u', type: 'sign_up', occurredAt: now - CAPI_MAX_AGE_MS, adsStatus: 'pending' });
            expect(await deliverAdsEvent('old', now)).toBe('failed');
            expect((await testDb.db.select().from(conversionEvents).where(eq(conversionEvents.id, 'old')))[0].adsAttempts).toBe(MAX_ADS_ATTEMPTS);
        });

        it('stops retrying an event OpenAI rejected as invalid', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid', { status: 400 })));
            await recordSignUp(browserRequest({ apa_ads_consent: 'granted' }), 'user-1');
            await vi.waitFor(async () => expect((await events())[0]).toMatchObject({ adsStatus: 'failed', adsAttempts: MAX_ADS_ATTEMPTS }));
            expect(await retryAdsEvents()).toEqual({ sent: 0, failed: 0 });
        });
    });
});
