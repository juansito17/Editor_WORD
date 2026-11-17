import { usesSecureCookies } from '@/lib/auth/cookies';

/**
 * Where a visitor came from: the UTM parameters of the ad or link they followed, and `oppref`,
 * the click identifier ChatGPT ads append to the landing URL. The proxy saves them in a cookie
 * when a page is opened with any of them (the last ad clicked wins); the conversion events
 * (conversions.ts) copy them, so the funnel report can tell campaigns apart and the Conversions
 * API can attribute a sign-up or a purchase to the ad click.
 *
 * Runs in the proxy too: no Node-only imports.
 */

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
export type UtmKey = typeof UTM_KEYS[number];

export interface Attribution extends Partial<Record<UtmKey, string>> {
    /** ChatGPT ads click id, exactly as received (the Conversions API wants it unmodified). */
    oppref?: string;
    /** The page the visitor landed on, e.g. "/apa". */
    landing?: string;
    /** When the visit happened (ms). */
    at: number;
}

/** 30 days: the window during which ChatGPT ads credit a conversion to the click. */
export const ATTRIBUTION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_UTM_LENGTH = 150;
const MAX_OPPREF_LENGTH = 512;
const MAX_LANDING_LENGTH = 100;

export function attributionCookieName(): string {
    return usesSecureCookies() ? '__Host-apa_attr' : 'apa_attr';
}

/** A value fit to keep: not empty, not too long, no control characters. */
function acceptable(value: unknown, maxLength: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}

/** The attribution in a landing URL, or null when it carries none. */
export function attributionFromUrl(url: URL, now = Date.now()): Attribution | null {
    const result: Attribution = { at: now };
    let found = false;
    for (const key of UTM_KEYS) {
        const value = url.searchParams.get(key)?.trim();
        if (acceptable(value, MAX_UTM_LENGTH)) {
            result[key] = value;
            found = true;
        }
    }
    const oppref = url.searchParams.get('oppref');
    if (acceptable(oppref, MAX_OPPREF_LENGTH)) {
        result.oppref = oppref;
        found = true;
    }
    if (!found) return null;
    if (acceptable(url.pathname, MAX_LANDING_LENGTH)) result.landing = url.pathname;
    return result;
}

export function encodeAttribution(attribution: Attribution): string {
    return JSON.stringify(attribution);
}

/** Reads the cookie back; anything malformed or forged into another shape is dropped. */
export function parseAttribution(value: string | null | undefined): Attribution | null {
    if (!value || value.length > 2000) return null;
    let raw: unknown;
    try {
        raw = JSON.parse(value);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return null;
    const result: Attribution = { at: record.at };
    for (const key of UTM_KEYS) if (acceptable(record[key], MAX_UTM_LENGTH)) result[key] = record[key];
    if (acceptable(record.oppref, MAX_OPPREF_LENGTH)) result.oppref = record.oppref;
    if (acceptable(record.landing, MAX_LANDING_LENGTH) && record.landing.startsWith('/')) result.landing = record.landing;
    return result.oppref || UTM_KEYS.some(key => result[key]) ? result : null;
}
