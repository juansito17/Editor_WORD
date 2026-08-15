import { afterEach, describe, expect, it } from 'vitest';

import { resolveCodexToken } from '../chat-edit/requestContextUtils';

describe('resolveCodexToken', () => {
    const originalToken = process.env.OPENAI_CODEX_TOKEN;

    afterEach(() => {
        if (originalToken === undefined) delete process.env.OPENAI_CODEX_TOKEN;
        else process.env.OPENAI_CODEX_TOKEN = originalToken;
    });

    it('no convierte un token de entorno antiguo en override de la sesión local', () => {
        process.env.OPENAI_CODEX_TOKEN = 'old-env-token';

        expect(resolveCodexToken(undefined)).toBeUndefined();
        expect(resolveCodexToken('')).toBeUndefined();
        expect(resolveCodexToken('manual-token')).toBe('manual-token');
    });
});
