import { NextResponse } from 'next/server';

import { pollGitHubCopilotAccessToken } from '@/lib/githubCopilotAuth';
import { apiRoute } from '@/lib/auth/apiRoute';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar el login con GitHub.';
}

async function handlePOST(req: Request) {
    try {
        const { deviceCode, intervalMs } = await req.json() as { deviceCode?: string; intervalMs?: number };
        if (!deviceCode?.trim()) {
            return NextResponse.json({ error: 'deviceCode es requerido.' }, { status: 400 });
        }

        const result = await pollGitHubCopilotAccessToken(deviceCode.trim(),
            typeof intervalMs === 'number' && Number.isFinite(intervalMs) ? Math.max(5000, intervalMs) : 5000);
        return NextResponse.json(result);
    } catch (error: unknown) {
        return NextResponse.json(
            { error: getErrorMessage(error) },
            { status: 500 },
        );
    }
}

export const POST = apiRoute(handlePOST, { personalOnly: true });
