import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import JSZip from 'jszip';
import { useTestDb } from './helpers/pgliteDb';
import { apiRoute } from '../src/lib/auth/apiRoute';
import { currentOwnerId, currentOwnerIsGuest, runAsOwner } from '../src/lib/auth/owner';
import { adoptGuestData, purgeStaleGuests, resetGuestStateForTest, resolveGuest } from '../src/lib/auth/guests';
import { createLoginSession, findSessionUser, upsertUser } from '../src/lib/auth/accounts';
import { pgSessionStore } from '../src/lib/storage/pgSessionStore';
import { sessionFolderStore } from '../src/lib/storage/sessionFolderStore';
import { listVersions, snapshotVersion } from '../src/lib/documentVersionStore';
import { readMedia, saveMedia } from '../src/lib/media/store';
import { users } from '../src/lib/db/schema';
import type { Db } from '../src/lib/db/client';

const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);

const whoAmI = apiRoute(async () => Response.json({ owner: currentOwnerId(), guest: currentOwnerIsGuest() }));
const accountOnly = apiRoute(async () => Response.json({ ok: true }), { requiresAccount: true });
const aiCall = apiRoute(async () => Response.json({ ok: true }), { aiRequest: true });

function call(handler: (req: Request) => Promise<Response>, cookie?: string, ip?: string) {
    const headers = new Headers();
    if (cookie) headers.set('cookie', cookie);
    if (ip) headers.set('x-forwarded-for', ip);
    return handler(new Request('https://editor.example/api/x', { headers }));
}

async function sessionIds() {
    return (await pgSessionStore.list()).map(s => s.id);
}

describe('guests', () => {
    let db: Db;
    let reset: () => Promise<void>;
    let close: () => Promise<void>;
    let stateDir: string;

    beforeAll(async () => {
        ({ db, reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
        resetGuestStateForTest();
        stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-guests-'));
        vi.stubEnv('APA_EDITOR_STATE_DIR', stateDir);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await fs.rm(stateDir, { recursive: true, force: true });
    });

    afterAll(async () => {
        await close();
    });

    it('creates one guest per token, even for parallel first calls', async () => {
        const [first, second] = await Promise.all([resolveGuest(TOKEN_A, 'ip'), resolveGuest(TOKEN_A, 'ip')]);
        expect(first.id).toBe(second.id);
        expect(first).toMatchObject({ isGuest: true, email: '' });
        expect((await resolveGuest(TOKEN_B, 'ip')).id).not.toBe(first.id);
    });

    it('runs requests of a guest cookie as that guest', async () => {
        const response = await call(whoAmI, `apa_guest=${TOKEN_A}`);
        const guest = await resolveGuest(TOKEN_A, 'ip');
        expect(await response.json()).toEqual({ owner: guest.id, guest: true });
        expect((await call(whoAmI)).status).toBe(401);
        expect((await call(whoAmI, 'apa_guest=no-es-un-token')).status).toBe(401);
    });

    it('a signed-in user is not a guest, even with an old guest cookie', async () => {
        const user = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const { token } = await createLoginSession(user.id);
        const response = await call(whoAmI, `apa_session=${token}; apa_guest=${TOKEN_A}`);
        expect(await response.json()).toEqual({ owner: user.id, guest: false });
    });

    it('asks guests to sign in for account features', async () => {
        const response = await call(accountOnly, `apa_guest=${TOKEN_A}`);
        expect(response.status).toBe(403);
        expect(response.headers.get('X-Requires-Account')).toBe('1');
        expect(await response.json()).toMatchObject({ requiresAccount: true });

        const user = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const { token } = await createLoginSession(user.id);
        expect((await call(accountOnly, `apa_session=${token}`)).status).toBe(200);
    });

    it('gives guests a daily AI allowance, per guest and per IP', async () => {
        vi.stubEnv('GUEST_AI_DAILY_LIMIT', '2');
        vi.stubEnv('TRUST_PROXY_HEADERS', 'true');
        expect((await call(aiCall, `apa_guest=${TOKEN_A}`, '10.0.0.1')).status).toBe(200);
        expect((await call(aiCall, `apa_guest=${TOKEN_A}`, '10.0.0.1')).status).toBe(200);
        const spent = await call(aiCall, `apa_guest=${TOKEN_A}`, '10.0.0.1');
        expect(spent.status).toBe(429);
        expect(spent.headers.get('X-Requires-Account')).toBe('1');
        expect((await spent.json()).error).toContain('2 consultas de IA gratuitas');

        // A fresh cookie from the same address gets a little more, then the IP limit (3×) stops it.
        for (let i = 0; i < 2; i++) expect((await call(aiCall, `apa_guest=${TOKEN_B}`, '10.0.0.1')).status).toBe(200);
        const otherToken = 'c'.repeat(64);
        expect((await call(aiCall, `apa_guest=${otherToken}`, '10.0.0.1')).status).toBe(200);
        expect((await call(aiCall, `apa_guest=${otherToken}`, '10.0.0.1')).status).toBe(429);

        // Accounts have no limit unless ACCOUNT_AI_DAILY_LIMIT is set.
        const user = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const { token } = await createLoginSession(user.id);
        for (let i = 0; i < 4; i++) expect((await call(aiCall, `apa_session=${token}`, '10.0.0.1')).status).toBe(200);
        vi.stubEnv('ACCOUNT_AI_DAILY_LIMIT', '4');
        expect((await call(aiCall, `apa_session=${token}`)).status).toBe(429);
    });

    it('GUEST_AI_DAILY_LIMIT=0 keeps the assistant for accounts', async () => {
        vi.stubEnv('GUEST_AI_DAILY_LIMIT', '0');
        expect((await call(aiCall, `apa_guest=${TOKEN_A}`)).status).toBe(429);
    });

    it('limits how many new guests one address can create', async () => {
        for (let i = 0; i < 30; i++) await resolveGuest(i.toString(16).padStart(64, '0'), '10.0.0.9');
        await expect(resolveGuest('f'.repeat(64), '10.0.0.9')).rejects.toThrow('Demasiadas sesiones de invitado');
        expect((await resolveGuest('f'.repeat(64), '10.0.0.10')).isGuest).toBe(true);
    });

    it('does not let guests upload project folders', async () => {
        const zip = new JSZip();
        zip.file('notas.md', '# hola');
        const bytes = await zip.generateAsync({ type: 'nodebuffer' });
        const guest = await resolveGuest(TOKEN_A, 'ip');
        await expect(runAsOwner(guest.id, () => saveMedia(bytes, 'tesis.zip', 'application/zip'), { guest: true }))
            .rejects.toMatchObject({ status: 403, requiresAccount: true });
    });

    it('moves the guest\'s work to the account on sign-in', async () => {
        const guest = await resolveGuest(TOKEN_A, 'ip');
        const asGuest = <T>(fn: () => T) => runAsOwner(guest.id, fn, { guest: true });
        const account = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' });
        const asAccount = <T>(fn: () => T) => runAsOwner(account.id, fn);

        await asAccount(() => sessionFolderStore().replace([{ id: 'f1', name: 'Tesis', createdAt: 1 }]));
        await asAccount(() => pgSessionStore.patch({ id: 's-cuenta', title: 'Antes' } as any));
        await asGuest(() => pgSessionStore.patch({ id: 's-invitado', title: 'Probando', folderId: 'f2' } as any));
        await asGuest(() => sessionFolderStore().replace([{ id: 'f1', name: 'Repetida', createdAt: 2 }, { id: 'f2', name: 'Prueba', createdAt: 3 }]));
        await asGuest(() => snapshotVersion('s-invitado', [{ type: 'Paragraph', text: 'v1' }], 'm'));
        const file = await asGuest(() => saveMedia(Buffer.from('# notas'), 'notas.md', 'text/markdown'));

        expect(await adoptGuestData(TOKEN_A, account.id)).toBe(guest.id);

        expect((await asAccount(sessionIds)).sort()).toEqual(['s-cuenta', 's-invitado']);
        expect(await asAccount(() => sessionFolderStore().list())).toEqual([
            { id: 'f1', name: 'Tesis', createdAt: 1 },
            { id: 'f2', name: 'Prueba', createdAt: 3 },
        ]);
        expect(await asAccount(() => listVersions('s-invitado'))).toHaveLength(1);
        expect((await asAccount(() => readMedia(file.id))).bytes.toString()).toBe('# notas');
        expect(await db.select().from(users).where(eq(users.id, guest.id))).toEqual([]);
        // The token no longer names anyone: a new visit starts a new, empty guest.
        const next = await resolveGuest(TOKEN_A, 'ip');
        expect(next.id).not.toBe(guest.id);
        expect(await runAsOwner(next.id, sessionIds)).toEqual([]);
    });

    it('dev login adopts the guest of the browser and clears its cookie', async () => {
        vi.stubEnv('AUTH_DEV_LOGIN', 'true');
        const guest = await resolveGuest(TOKEN_A, 'ip');
        await runAsOwner(guest.id, () => pgSessionStore.patch({ id: 's-prueba', title: 'Mi primer SRS' } as any), { guest: true });
        const { POST } = await import('../src/app/api/auth/dev-login/route');
        const response = await POST(new Request('http://127.0.0.1:3000/api/auth/dev-login', {
            method: 'POST',
            headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', cookie: `apa_guest=${TOKEN_A}` },
            body: JSON.stringify({ email: 'ana@ejemplo.com' }),
        }));
        const cookies = response.headers.getSetCookie();
        expect(cookies.some(cookie => cookie.startsWith('apa_guest=;') && cookie.includes('Max-Age=0'))).toBe(true);
        const token = decodeURIComponent(/apa_session=([^;]+)/.exec(cookies.join('\n'))![1]);
        const user = await findSessionUser(token);
        expect(await runAsOwner(user!.id, sessionIds)).toEqual(['s-prueba']);
    });

    it('purges idle guests with their data, and keeps active ones', async () => {
        const now = Date.now();
        // The active guest first: creating a guest also starts an hourly purge in the background.
        const active = await resolveGuest(TOKEN_B, 'ip', now);
        await new Promise(resolve => setTimeout(resolve, 20));
        const old = await resolveGuest(TOKEN_A, 'ip', now - 40 * 24 * 60 * 60 * 1000);
        await runAsOwner(old.id, () => pgSessionStore.patch({ id: 's-viejo', title: 'x' } as any), { guest: true });
        const file = await runAsOwner(old.id, () => saveMedia(Buffer.from('# viejo'), 'v.md', 'text/markdown'), { guest: true });
        await runAsOwner(active.id, () => pgSessionStore.patch({ id: 's-activo', title: 'y' } as any), { guest: true });

        expect(await purgeStaleGuests(now, true)).toBe(1);
        expect(await runAsOwner(active.id, sessionIds)).toEqual(['s-activo']);
        expect(await db.select().from(users).where(eq(users.id, old.id))).toEqual([]);
        await expect(fs.stat(path.join(stateDir, 'media', `${file.id}.bin`))).rejects.toThrow();
        // Accounts are never purged.
        const account = await upsertUser({ subject: 'g-1', email: 'ana@gmail.com' }, now - 400 * 24 * 60 * 60 * 1000);
        await purgeStaleGuests(now, true);
        expect(await db.select().from(users).where(eq(users.id, account.id))).toHaveLength(1);
    });
});
