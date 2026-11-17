import { createHash } from 'node:crypto';
import type { Attribution } from './attribution';

/**
 * ChatGPT ads Conversions API (server to server), as documented at
 * https://developers.openai.com/ads/conversions-api: POST https://bzr.openai.com/v1/events?pid=<PIXEL-ID>
 * with the Conversions API key as a bearer token. Create both in Ads Manager > Conversions.
 *
 * - NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID: the Pixel ID (also loads the pixel in the browser).
 * - OPENAI_ADS_CAPI_KEY: the Conversions API key (server only).
 * - OPENAI_ADS_CAPI_VALIDATE_ONLY=true: OpenAI checks the events without saving them (to try the setup).
 *
 * Only what the conversion needs is sent: the event, its value, `oppref` (the ad click),
 * the pixel's browser id and a SHA-256 of our internal user id. No email, name or IP.
 */

export const CAPI_ENDPOINT = 'https://bzr.openai.com/v1/events';
/** OpenAI rejects events older than this. */
export const CAPI_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface OpenAiAdsConfig {
    pixelId: string;
    apiKey: string;
    validateOnly: boolean;
}

export function openAiAdsConfig(): OpenAiAdsConfig | null {
    const pixelId = process.env.NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID?.trim();
    const apiKey = process.env.OPENAI_ADS_CAPI_KEY?.trim();
    if (!pixelId || !apiKey) return null;
    return { pixelId, apiKey, validateOnly: process.env.OPENAI_ADS_CAPI_VALIDATE_ONLY?.trim().toLowerCase() === 'true' };
}

export type ConversionType = 'sign_up' | 'first_export' | 'checkout' | 'purchase';

/** What was recorded about a visit: the ad attribution plus the pixel's browser id. */
export interface StoredAttribution extends Attribution {
    /** The pixel's `__obref` cookie (only kept with consent). */
    obref?: string;
}

export interface ConversionRecord {
    id: string;
    type: ConversionType;
    ownerId: string;
    occurredAt: number;
    amountInCents: number | null;
    currency: string | null;
    planId: string | null;
    paymentKind: string | null;
    attribution: StoredAttribution | null;
}

/** Page where each conversion happens (the API requires a source URL for web events). */
const SOURCE_PATHS: Record<ConversionType, string> = {
    sign_up: '/login',
    first_export: '/editor',
    checkout: '/planes',
    purchase: '/pago',
};

/** Custom event for the first Word export: no standard event describes it. */
export const FIRST_EXPORT_EVENT_NAME = 'first_docx_export';

export function sha256Hex(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** The Conversions API event for one of our conversions. */
export function capiEvent(record: ConversionRecord, siteUrl: string): Record<string, unknown> {
    const money = record.amountInCents != null && record.currency ? { amount: record.amountInCents, currency: record.currency } : {};
    const plan = record.planId ? [{ id: record.planId, content_type: 'plan', quantity: 1 }] : undefined;
    let shape: Record<string, unknown>;
    switch (record.type) {
        case 'sign_up':
            shape = { type: 'registration_completed', data: { type: 'customer_action' } };
            break;
        case 'first_export':
            shape = { type: 'custom', custom_event_name: FIRST_EXPORT_EVENT_NAME, data: { type: 'custom' } };
            break;
        case 'checkout':
            shape = { type: 'checkout_started', data: { type: 'contents', ...money, ...(plan ? { contents: plan } : {}) } };
            break;
        case 'purchase':
            shape = record.paymentKind === 'subscription'
                ? { type: 'subscription_created', data: { type: 'plan_enrollment', ...(record.planId ? { plan_id: record.planId } : {}), ...money } }
                : { type: 'order_created', data: { type: 'contents', ...money, ...(plan ? { contents: plan } : {}) } };
            break;
    }
    const user: Record<string, unknown> = { external_ids_sha256: [sha256Hex(record.ownerId)] };
    if (record.attribution?.obref) user.obref = record.attribution.obref;
    return {
        id: record.id,
        ...shape,
        timestamp_ms: record.occurredAt,
        ...(record.attribution?.oppref ? { oppref: record.attribution.oppref } : {}),
        source_url: `${siteUrl}${SOURCE_PATHS[record.type]}`,
        action_source: 'web',
        user,
    };
}

export class CapiError extends Error {
    constructor(message: string, readonly retryable: boolean) {
        super(message);
        this.name = 'CapiError';
    }
}

/** Sends events; throws `CapiError` (retryable for network errors, 429 and 5xx). */
export async function sendCapiEvents(config: OpenAiAdsConfig, events: Record<string, unknown>[], fetchImpl: typeof fetch = fetch): Promise<void> {
    let response: Response;
    try {
        response = await fetchImpl(`${CAPI_ENDPOINT}?pid=${encodeURIComponent(config.pixelId)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ validate_only: config.validateOnly, events }),
            signal: AbortSignal.timeout(10_000),
        });
    } catch (error) {
        throw new CapiError(`sin respuesta: ${error instanceof Error ? error.message : String(error)}`, true);
    }
    if (response.ok) return;
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new CapiError(`HTTP ${response.status}${detail ? `: ${detail}` : ''}`, response.status === 429 || response.status >= 500);
}
