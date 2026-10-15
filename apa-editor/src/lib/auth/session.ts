import { isCommercialEdition } from '@/lib/edition';
import { isPostgresEnabled } from '@/lib/db/client';
import { findSessionUser, type AccountUser } from './accounts';
import { clientIp, guestCookieName, isGuestToken, readCookie, sessionCookieName } from './cookies';
import { resolveGuest } from './guests';

export * from './cookies';

/** The commercial edition keeps accounts in Postgres: refuse to run on the JSON files. */
export function assertCommercialStorage(): void {
    if (isCommercialEdition() && !isPostgresEnabled()) {
        throw new Error('La edición comercial requiere PostgreSQL (DATABASE_URL); STORAGE_BACKEND=file es solo para la edición personal.');
    }
}

/** The signed-in user of a request; else its guest (when it has a guest cookie); else null. */
export async function authenticate(request: Request, options: { allowGuest?: boolean } = {}): Promise<AccountUser | null> {
    const token = readCookie(request, sessionCookieName());
    if (token) {
        assertCommercialStorage();
        const user = await findSessionUser(token);
        if (user) return user;
    }
    if (options.allowGuest === false) return null;
    const guestToken = readCookie(request, guestCookieName());
    if (!isGuestToken(guestToken)) return null;
    assertCommercialStorage();
    return resolveGuest(guestToken, clientIp(request));
}
