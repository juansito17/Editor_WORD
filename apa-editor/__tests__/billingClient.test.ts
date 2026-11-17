import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptJwe, tokenizeCard } from '@/app/planes/cardToken';
import { CreditsExhaustedError, creditsExhaustedPayload } from '@/lib/billing/meter';
import { sendChatEditStreamError } from '@/lib/chat-edit/streamErrorHandling';

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
    const bytes = Buffer.from(value, 'base64url');
    const copy = new Uint8Array(new ArrayBuffer(bytes.length));
    copy.set(bytes);
    return copy;
}

async function rsaKeyPair() {
    const pair = await crypto.subtle.generateKey(
        { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['encrypt', 'decrypt'],
    );
    const spki = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
    const pem = `-----BEGIN PUBLIC KEY-----\n${spki.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----`;
    return { pem, privateKey: pair.privateKey };
}

/** What Wompi does with the payload: RSA-OAEP-256 unwraps the key, A256GCM opens the content. */
async function decryptJwe(jwe: string, privateKey: CryptoKey): Promise<{ header: unknown; plaintext: string }> {
    const [header, encryptedKey, iv, ciphertext, tag] = jwe.split('.');
    const cek = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, fromBase64Url(encryptedKey));
    const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
    const sealed = new Uint8Array([...fromBase64Url(ciphertext), ...fromBase64Url(tag)]);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: new TextEncoder().encode(header), tagLength: 128 }, aesKey, sealed);
    return { header: JSON.parse(Buffer.from(header, 'base64url').toString('utf8')), plaintext: new TextDecoder().decode(plain) };
}

describe('card tokenization (browser → Wompi)', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('encrypts the card as a compact JWE that the key holder can open', async () => {
        const { pem, privateKey } = await rsaKeyPair();
        const jwe = await encryptJwe(pem, '{"number":"4242424242424242"}');
        expect(jwe.split('.')).toHaveLength(5);
        expect(jwe).not.toMatch(/[+/=]/);
        const { header, plaintext } = await decryptJwe(jwe, privateKey);
        expect(header).toEqual({ alg: 'RSA-OAEP-256', enc: 'A256GCM' });
        expect(plaintext).toBe('{"number":"4242424242424242"}');
    });

    it('sends the encrypted card with the public key and returns the token id', async () => {
        const { pem, privateKey } = await rsaKeyPair();
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            if (url.endsWith('/tokens/keys/tokenization')) return Response.json({ data: { publicKey: pem } });
            return Response.json({ status: 'CREATED', data: { id: 'tok_test_1' } }, { status: 201 });
        }));

        const token = await tokenizeCard('https://sandbox.wompi.co/v1', 'pub_test_abc', {
            number: '4242 4242 4242 4242', cvc: '123', expMonth: '8', expYear: '2029', holder: ' Ana Pérez ',
        });

        expect(token).toBe('tok_test_1');
        expect(calls.map(call => call.url)).toEqual(['https://sandbox.wompi.co/v1/tokens/keys/tokenization', 'https://sandbox.wompi.co/v1/tokens/cards']);
        const post = calls[1].init!;
        expect((post.headers as Record<string, string>).Authorization).toBe('Bearer pub_test_abc');
        const body = JSON.parse(String(post.body));
        expect(body.number).toBeUndefined();
        const { plaintext } = await decryptJwe(body.payload, privateKey);
        expect(JSON.parse(plaintext)).toEqual({ number: '4242424242424242', cvc: '123', exp_month: '08', exp_year: '29', card_holder: 'Ana Pérez' });
    });

    it('falls back to the plain request when the tokenization key is unavailable', async () => {
        const bodies: unknown[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            if (url.endsWith('/tokens/keys/tokenization')) return new Response('not found', { status: 404 });
            bodies.push(JSON.parse(String(init?.body)));
            return Response.json({ data: { id: 'tok_test_2' } }, { status: 201 });
        }));
        await expect(tokenizeCard('https://sandbox.wompi.co/v1', 'pub_test_abc', {
            number: '4242424242424242', cvc: '123', expMonth: '12', expYear: '29', holder: 'Ana',
        })).resolves.toBe('tok_test_2');
        expect(bodies[0]).toMatchObject({ number: '4242424242424242', exp_month: '12', exp_year: '29' });
    });

    it("shows Wompi's validation message when the card is rejected", async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url.endsWith('/tokens/keys/tokenization')) return new Response('', { status: 404 });
            return Response.json({ error: { type: 'INPUT_VALIDATION_ERROR', messages: { number: ['El número de tarjeta no es válido'] } } }, { status: 422 });
        }));
        await expect(tokenizeCard('https://sandbox.wompi.co/v1', 'pub_test_abc', {
            number: '1', cvc: '1', expMonth: '1', expYear: '1', holder: 'x',
        })).rejects.toThrow('El número de tarjeta no es válido');
    });
});

describe('credit exhaustion in streamed answers', () => {
    it('marks the event so the client offers the plans (or signing in, to a guest)', () => {
        expect(creditsExhaustedPayload(new CreditsExhaustedError(false))).toEqual({ error: expect.stringContaining('/planes'), creditsExhausted: true });
        expect(creditsExhaustedPayload(new CreditsExhaustedError(true))).toMatchObject({ creditsExhausted: true, requiresAccount: true });
        expect(creditsExhaustedPayload(new Error('otro'))).toBeNull();
    });

    it('the chat sends it once, as is, without a retry or a rate-limit wait', async () => {
        const sent: object[] = [];
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        await sendChatEditStreamError({ error: new CreditsExhaustedError(false), send: async payload => { sent.push(payload); } });
        expect(sent).toEqual([{ error: expect.stringContaining('crédito'), creditsExhausted: true }]);
        expect(consoleError).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });
});
