/**
 * Card tokenization in the browser, straight to Wompi with the public key: the card number never
 * reaches our server. Wompi asks for the card encrypted as a compact JWE (RSA-OAEP-256 + A256GCM)
 * with its tokenization key; when that key cannot be fetched, the documented plain request is used.
 */

export interface CardInput {
    number: string;
    cvc: string;
    expMonth: string;
    expYear: string;
    holder: string;
}

function base64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): ArrayBuffer {
    const body = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
}

/** Compact JWE: header.encryptedKey.iv.ciphertext.tag */
export async function encryptJwe(publicKeyPem: string, plaintext: string): Promise<string> {
    const encoder = new TextEncoder();
    const header = base64Url(encoder.encode(JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })));
    const rsaKey = await crypto.subtle.importKey('spki', pemToDer(publicKeyPem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const cek = crypto.getRandomValues(new Uint8Array(32));
    const encryptedKey = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsaKey, cek));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(header), tagLength: 128 }, aesKey, encoder.encode(plaintext)));
    const ciphertext = sealed.slice(0, sealed.length - 16);
    const tag = sealed.slice(sealed.length - 16);
    return [header, base64Url(encryptedKey), base64Url(iv), base64Url(ciphertext), base64Url(tag)].join('.');
}

function wompiError(json: any, fallback: string): string {
    const messages = json?.error?.messages;
    if (messages && typeof messages === 'object') {
        const first = Object.values(messages).flat()[0];
        if (typeof first === 'string') return first;
    }
    return json?.error?.reason || fallback;
}

export async function tokenizeCard(apiUrl: string, publicKey: string, card: CardInput): Promise<string> {
    const plain = {
        number: card.number.replace(/\D/g, ''),
        cvc: card.cvc.replace(/\D/g, ''),
        exp_month: card.expMonth.replace(/\D/g, '').padStart(2, '0').slice(-2),
        exp_year: card.expYear.replace(/\D/g, '').slice(-2),
        card_holder: card.holder.trim(),
    };
    const auth = { Authorization: `Bearer ${publicKey}` };
    let body: Record<string, unknown> = plain;
    try {
        const keyResponse = await fetch(`${apiUrl}/tokens/keys/tokenization`, { headers: auth });
        const pem = keyResponse.ok ? (await keyResponse.json())?.data?.publicKey : null;
        if (typeof pem === 'string' && pem.includes('PUBLIC KEY')) body = { payload: await encryptJwe(pem, JSON.stringify(plain)) };
    } catch {
        // Wompi documents the plain request for clients that cannot encrypt.
    }
    const response = await fetch(`${apiUrl}/tokens/cards`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.data?.id) throw new Error(wompiError(json, 'Wompi no aceptó la tarjeta. Revisa los datos.'));
    return json.data.id as string;
}
