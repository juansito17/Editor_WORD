import { NextResponse } from 'next/server';
import { discoverCodexModels, resolveCodexToken } from '@/lib/llm/providers/openai-codex';

export const runtime = 'nodejs';

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => ({})) as { codexToken?: string };
        const token = body.codexToken?.trim() || resolveCodexToken();
        const models = await discoverCodexModels({ token });
        return NextResponse.json({ models });
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : String(error) },
            { status: 500 },
        );
    }
}

