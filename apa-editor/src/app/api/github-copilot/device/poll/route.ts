import { NextResponse } from 'next/server';

import { pollGitHubCopilotAccessToken } from '@/lib/githubCopilotAuth';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar el login con GitHub.';
}

export async function POST(req: Request) {
    try {
        const { deviceCode } = await req.json() as { deviceCode?: string };
        if (!deviceCode?.trim()) {
            return NextResponse.json({ error: 'deviceCode es requerido.' }, { status: 400 });
        }

        const result = await pollGitHubCopilotAccessToken(deviceCode.trim());
        return NextResponse.json(result);
    } catch (error: unknown) {
        return NextResponse.json(
            { error: getErrorMessage(error) },
            { status: 500 },
        );
    }
}
