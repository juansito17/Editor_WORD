import { isCommercialEdition, personalOnlyRoute } from '@/lib/edition';
import { LOCAL_OWNER_ID, runAsOwner } from './owner';
import { assertCommercialStorage, authenticate, clientIp } from './session';
import { GuestLimitError } from './guests';
import { consumeAiRequest } from './usage';
import { CreditsExhaustedError, openBillingMeter } from '@/lib/billing/meter';

/**
 * Every API route handler is wrapped by `apiRoute`: it decides whose data the request touches.
 *
 * - Personal edition: the single local owner (access is limited to loopback by src/proxy.ts).
 * - Commercial edition: the signed-in user, or the browser's guest (people try the editor
 *   without an account). No session and no guest cookie means 401. Routes marked
 *   `requiresAccount` answer 403 to guests; `aiRequest` routes spend the daily AI allowance
 *   and get a billing meter: only they may use the server's API keys, and what those calls cost
 *   is debited from the owner's credit (src/lib/billing/meter.ts).
 *
 * `__tests__/apiRouteCoverage.test.ts` fails when a route exports a handler without it.
 */

// Next passes route params as a second argument; plain handlers ignore it.
type RouteHandler<R extends Request, C> = (request: R, context: C) => Response | Promise<Response>;

export interface ApiRouteOptions {
    /** Routes for providers the commercial edition does not offer: 404 there. */
    personalOnly?: boolean;
    /** Login routes: they run before there is a user. */
    public?: boolean;
    /** Features guests do not get (expensive or meant for regular use): sign in first. */
    requiresAccount?: boolean;
    /** Runs a model: counts against the daily AI limit (see `consumeAiRequest`) and may spend AI credit. */
    aiRequest?: boolean;
}

/** Header the client looks for to offer the plans page (see src/app/AccountPrompt.tsx). */
export const CREDITS_EXHAUSTED_HEADER = 'X-Credits-Exhausted';

/** Header the client looks for to offer signing in (see src/app/AccountPrompt.tsx). */
export const REQUIRES_ACCOUNT_HEADER = 'X-Requires-Account';

export function unauthorizedResponse(): Response {
    return Response.json(
        { error: 'Inicia sesión para continuar.', login: '/login' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
}

/** A guest reached a feature that needs an account (403), or used up its free allowance (429). */
export function accountRequiredResponse(message: string, status: 403 | 429 = 403): Response {
    return Response.json(
        { error: message, requiresAccount: true, login: '/login' },
        { status, headers: { 'Cache-Control': 'no-store', [REQUIRES_ACCOUNT_HEADER]: '1' } },
    );
}

export function apiRoute<R extends Request = Request, C = unknown>(handler: RouteHandler<R, C>, options: ApiRouteOptions = {}): (request: R, context?: C) => Promise<Response> {
    return async (request, rawContext) => {
        const context = rawContext as C;
        if (options.personalOnly) {
            const blocked = personalOnlyRoute();
            if (blocked) return blocked;
        }
        if (options.public) return handler(request, context);
        if (!isCommercialEdition()) return runAsOwner(LOCAL_OWNER_ID, () => handler(request, context));
        assertCommercialStorage();
        let user;
        try {
            user = await authenticate(request);
        } catch (error) {
            if (error instanceof GuestLimitError) return accountRequiredResponse(error.message, 429);
            throw error;
        }
        if (!user) return unauthorizedResponse();
        if (options.requiresAccount && user.isGuest) return accountRequiredResponse('Inicia sesión para usar esta función.');
        if (options.aiRequest) {
            const quota = await consumeAiRequest(user, clientIp(request));
            if (!quota.allowed) {
                if (user.isGuest) return accountRequiredResponse(quota.message!, 429);
                return Response.json({ error: quota.message }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
            }
        }
        const billing = options.aiRequest ? await openBillingMeter(user) : undefined;
        try {
            return await runAsOwner(user.id, () => handler(request, context), { guest: user.isGuest, billing });
        } catch (error) {
            if (error instanceof CreditsExhaustedError) return creditsExhaustedResponse(error);
            throw error;
        }
    };
}

/** No AI credit left for a call that needed the server's keys (402; guests are offered to sign in). */
export function creditsExhaustedResponse(error: CreditsExhaustedError): Response {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', [CREDITS_EXHAUSTED_HEADER]: '1' };
    if (error.guest) headers[REQUIRES_ACCOUNT_HEADER] = '1';
    return Response.json({ error: error.message, creditsExhausted: true, ...(error.guest ? { requiresAccount: true, login: '/login' } : { plans: '/planes' }) }, { status: 402, headers });
}

/** Local login without Google, for development and tests only. Never on in production. */
export function isDevLoginEnabled(): boolean {
    return process.env.NODE_ENV !== 'production' && process.env.AUTH_DEV_LOGIN?.trim().toLowerCase() === 'true';
}
