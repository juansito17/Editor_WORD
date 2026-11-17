/**
 * Consent to ad measurement (ChatGPT ads: the OpenAI pixel in the browser and the Conversions
 * API from the server). Colombian data protection law (Ley 1581 de 2012) asks for prior,
 * informed authorization, so by default nothing is shared with OpenAI until the visitor
 * accepts in the banner (src/app/AdsMeasurement.tsx). The choice lives in a cookie the browser
 * script writes and the server reads when it records a conversion.
 *
 * OPENAI_ADS_CONSENT=implicit treats "no answer yet" as consent (an explicit rejection is still
 * honored). Decide that with whoever reviews the privacy policy.
 *
 * Shared by browser and server code: no Node-only imports.
 */

export const ADS_CONSENT_COOKIE = 'apa_ads_consent';
export const ADS_CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export type AdsConsent = 'granted' | 'denied';

export function parseAdsConsent(value: string | null | undefined): AdsConsent | null {
    return value === 'granted' || value === 'denied' ? value : null;
}

/** Whether a conversion may be shared with OpenAI, given the visitor's answer (null: none yet). */
export function adsMeasurementAllowed(consent: AdsConsent | null, mode = process.env.OPENAI_ADS_CONSENT): boolean {
    if (consent === 'denied') return false;
    if (consent === 'granted') return true;
    return mode?.trim().toLowerCase() === 'implicit';
}
