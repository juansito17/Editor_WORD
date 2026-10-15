import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from './helpers/pgliteDb';
import { createLoginSession, deleteLoginSession, findSessionUser, SESSION_TTL_MS, upsertUser } from '../src/lib/auth/accounts';
import { apiRoute } from '../src/lib/auth/apiRoute';
import { currentOwnerId, LOCAL_OWNER_ID } from '../src/lib/auth/owner';
import { readCookie, safeReturnPath, serializeCookie, sessionCookieName } from '../src/lib/auth/session';
import { isEmailAllowed, parsePendingLogin } from '../src/lib/auth/google';
import { guardApiRequest } from '../src/proxy';

const ownerEcho = apiRoute(async () => Response.json({ owner: currentOwnerId() }));

function request(url: string, init: RequestInit & { cookie?: string } = {}) {
    const headers = new Headers(init.headers);
    if (init.cookie) headers.set('cookie', init.cookie);
    return new Request(url, { ...init, headers });
}

describe('auth helpers', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('only returns to relative paths of the app', () => {
        expect(safeReturnPath('/?doc=1')).toBe('/?doc=1');
        expect(safeReturnPath('https://evil.example')).toBe('/');
        expect(safeReturnPath('//evil.example')).toBe('/');
        expect(safeReturnPath('/\\evil.example')).toBe('/');
        expect(safeReturnPath(null)).toBe('/');
        expect(safeReturnPath('/login?next=%2F')).toBe('/');
        expect(safeReturnPath('/loginfo')).toBe('/loginfo');
    });

    it('applies the optional email allowlist', () => {
        expect(isEmailAllowed('quien@sea.com', {} as NodeJS.ProcessEnv)).toBe(true);
        const env = { AUTH_ALLOWED_EMAILS: 'Profe@Gmail.com', AUTH_ALLOWED_DOMAINS: '@elpoli.edu.co' } as unknown as NodeJS.ProcessEnv;
        expect(isEmailAllowed('profe@gmail.com', env)).toBe(true);
        expect(isEmailAllowed('ana@elpoli.edu.co', env)).toBe(true);
        expect(isEmailAllowed('ana@notelpoli.edu.co', env)).toBe(false);
        expect(isEmailAllowed('otro@gmail.com', env)).toBe(false);
    });

    it('uses __Host- cookies with Secure over HTTPS only', () => {
        vi.stubEnv('APP_BASE_URL', 'https://editor.example.com');
        expect(sessionCookieName()).toBe('__Host-apa_session');
        expect(serializeCookie(sessionCookieName(), 't', 60)).toBe('__Host-apa_session=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');
        vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3000');
        expect(sessionCookieName()).toBe('apa_session');
        expect(serializeCookie('apa_session', 't', 60)).not.toContain('Secure');
    });

    it('reads one cookie among several and rejects a malformed OAuth state', () => {
        expect(readCookie(request('http://x/', { cookie: 'a=1; apa_session=abc%3D; b=2' }), 'apa_session')).toBe('abc=');
        expect(parsePendingLogin('{"state":"s"}')).toBeNull();
        expect(parsePendingLogin('no json')).toBeNull();
    });
});

describe('proxy rules by edition', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('personal: loopback only, as before', () => {
        expect(guardApiRequest(request('http://127.0.0.1:3000/api/format-apa', { headers: { host: '127.0.0.1:3000' } }))).toBeNull();
        expect(guardApiRequest(request('http://editor.example.com/api/format-apa', { headers: { host: 'editor.example.com' } }))?.status).toBe(401);
    });

    it('commercial: any host with a session cookie; login routes without one; no cross-site writes', () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        const host = { host: 'editor.example.com' };
        expect(guardApiRequest(request('http://editor.example.com/api/format-apa', { headers: host }))?.status).toBe(401);
        expect(guardApiRequest(request('http://editor.example.com/api/format-apa', { headers: host, cookie: 'apa_session=t' }))).toBeNull();
        expect(guardApiRequest(request('http://editor.example.com/api/auth/me', { headers: host }))).toBeNull();
        // The personal API token is no way in.
        vi.stubEnv('APA_EDITOR_API_TOKEN', 'secreto');
        expect(guardApiRequest(request('http://editor.example.com/api/format-apa', { headers: { ...host, authorization: 'Bearer secreto' } }))?.status).toBe(401);
        expect(guardApiRequest(request('http://editor.example.com/api/sessions', {
            method: 'POST', headers: { ...host, origin: 'https://evil.example' }, cookie: 'apa_session=t',
        }))?.status).toBe(403);
    });
});

describe('accounts and login sessions', () => {
    let reset: () => Promise<void>;
    let close: () => Promise<void>;

    beforeAll(async () => {
        ({ reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
        await close();
    });

    it('creates the account once and refreshes its profile', async () => {
        const first = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com', name: 'Ana' });
        const again = await upsertUser({ subject: 'g-1', email: 'ana.nueva@gmail.com', name: 'Ana M.' });
        expect(again.id).toBe(first.id);
        expect(again).toMatchObject({ email: 'ana.nueva@gmail.com', name: 'Ana M.' });
        expect((await upsertUser({ subject: 'g-2', email: 'beto@gmail.com' })).id).not.toBe(first.id);
    });

    it('finds the user of a live session, not of an expired or closed one', async () => {
        const user = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const { token } = await createLoginSession(user.id, 1_000);
        expect(await findSessionUser(token, 2_000)).toMatchObject({ id: user.id, email: 'ana@gmail.com' });
        expect(await findSessionUser(token, 1_000 + SESSION_TTL_MS + 1)).toBeNull();
        expect(await findSessionUser(`${token}x`, 2_000)).toBeNull();
        await deleteLoginSession(token);
        expect(await findSessionUser(token, 2_000)).toBeNull();
    });

    it('apiRoute: the local owner in the personal edition', async () => {
        const response = await ownerEcho(request('http://127.0.0.1:3000/api/x'));
        expect(await response.json()).toEqual({ owner: LOCAL_OWNER_ID });
    });

    it('apiRoute: 401 without a valid session, the user as owner with one', async () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect((await ownerEcho(request('http://x/api/x'))).status).toBe(401);
        expect((await ownerEcho(request('http://x/api/x', { cookie: 'apa_session=inventado' }))).status).toBe(401);

        const user = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const { token } = await createLoginSession(user.id);
        const response = await ownerEcho(request('http://x/api/x', { cookie: `apa_session=${token}` }));
        expect(await response.json()).toEqual({ owner: user.id });
    });

    it('apiRoute: personal-only routes are 404 in the commercial edition', async () => {
        const codexRoute = apiRoute(async () => Response.json({ ok: true }), { personalOnly: true });
        expect((await codexRoute(request('http://127.0.0.1/api/codex-auth'))).status).toBe(200);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect((await codexRoute(request('http://x/api/codex-auth'))).status).toBe(404);
    });

    it('dev login: only when enabled, outside production and on loopback', async () => {
        const { POST } = await import('../src/app/api/auth/dev-login/route');
        const login = (host: string) => POST(request(`http://${host}/api/auth/dev-login`, {
            method: 'POST', headers: { host, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'prueba@ejemplo.com' }),
        }));
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect((await login('127.0.0.1:3000')).status).toBe(404);

        vi.stubEnv('AUTH_DEV_LOGIN', 'true');
        expect((await login('editor.example.com')).status).toBe(404);
        const response = await login('127.0.0.1:3000');
        expect(response.status).toBe(200);
        const token = /apa_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
        expect(await findSessionUser(decodeURIComponent(token!))).toMatchObject({ email: 'prueba@ejemplo.com' });

        vi.stubEnv('NODE_ENV', 'production');
        expect((await login('127.0.0.1:3000')).status).toBe(404);
    });
});
