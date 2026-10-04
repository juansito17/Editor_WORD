import { NextResponse } from 'next/server';
import { discoverCodexModels, resolveCodexToken } from '@/lib/llm/providers/openai-codex';
import { ensureCodexAuthFileCredentials } from '@/lib/llm/providers/codex/auth-file';
import { resolveCodexCredential } from '@/lib/llm/providers/codex/credentials';

export const runtime = 'nodejs';

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => ({})) as { codexToken?: string };
        ensureCodexAuthFileCredentials();
        const credential = await resolveCodexCredential(body.codexToken?.trim() || undefined);
        const token = credential?.accessToken || resolveCodexToken(body.codexToken?.trim() || undefined);
        let source: 'static' | 'authenticated' = 'static';
        const models = await discoverCodexModels({ token, accountId: credential?.accountId, onSource: value => { source = value; } });
        // `authenticated` means the list is what this account's plan serves.
        return NextResponse.json({ models, source });
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : String(error) },
            { status: 500 },
        );
    }
}

