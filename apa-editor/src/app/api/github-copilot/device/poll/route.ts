import { NextResponse } from 'next/server';

import { pollGitHubCopilotAccessToken } from '@/lib/githubCopilotAuth';

export async function POST(req: Request) {
    try {
        const { deviceCode } = await req.json() as { deviceCode?: string };
        if (!deviceCode?.trim()) {
            return NextResponse.json({ error: 'deviceCode es requerido.' }, { status: 400 });
        }

        const result = await pollGitHubCopilotAccessToken(deviceCode.trim());
        return NextResponse.json(result);
    } catch (error: any) {
        return NextResponse.json(
            { error: error?.message ?? 'No se pudo completar el login con GitHub.' },
            { status: 500 },
        );
    }
}
