'use client';

/**
 * "Continuar en el computador": many visitors arrive from a phone (ChatGPT ads run in the
 * mobile app), while the editor needs a large screen. These helpers hand them the link to open
 * later on a computer: the share sheet when there is one (WhatsApp, email…), else the clipboard.
 */

/** Ad parameters of the current visit, carried into the shared link so the computer visit is attributed too. */
const CARRIED_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'oppref'];

export function linkForComputer(path: string, from: Location = window.location): string {
    const url = new URL(path, from.origin);
    const current = new URLSearchParams(from.search);
    for (const name of CARRIED_PARAMS) {
        const value = current.get(name);
        if (value && !url.searchParams.has(name)) url.searchParams.set(name, value);
    }
    return url.toString();
}

export type ShareOutcome = 'shared' | 'copied' | 'failed';

export async function shareOrCopy(url: string, title: string, text: string): Promise<ShareOutcome> {
    if (typeof navigator.share === 'function') {
        try {
            await navigator.share({ title, text, url });
            return 'shared';
        } catch (error) {
            // The person closed the share sheet: nothing else to do.
            if (error instanceof DOMException && error.name === 'AbortError') return 'failed';
        }
    }
    try {
        await navigator.clipboard.writeText(url);
        return 'copied';
    } catch {
        return 'failed';
    }
}
