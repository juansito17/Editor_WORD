import { NextResponse } from 'next/server';
import { getCodexAuthStatus } from '@/lib/llm/providers/codex/auth-file';

export const runtime = 'nodejs';

export async function GET() {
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
