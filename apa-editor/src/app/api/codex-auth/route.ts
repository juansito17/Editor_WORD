import { NextResponse } from 'next/server';
import { getCodexAuthStatus } from '@/lib/llm/providers/codex/auth-file';
import { apiRoute } from '@/lib/auth/apiRoute';

export const runtime = 'nodejs';

async function handleGET() {
    try {
        const status = await getCodexAuthStatus();
        return NextResponse.json(status);
    } catch (error) {
        return NextResponse.json(
            { authenticated: false, accountIdPresent: false, refreshable: false, error: error instanceof Error ? error.message : String(error) },
            { status: 500 },
        );
    }
}

export const GET = apiRoute(handleGET, { personalOnly: true });
