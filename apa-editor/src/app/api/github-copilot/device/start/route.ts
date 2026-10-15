import { NextResponse } from 'next/server';

import { requestGitHubCopilotDeviceCode } from '@/lib/githubCopilotAuth';
import { apiRoute } from '@/lib/auth/apiRoute';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo iniciar el login con GitHub.';
}

async function handlePOST() {
    try {
        const device = await requestGitHubCopilotDeviceCode('read:user');

        return NextResponse.json({
            deviceCode: device.device_code,
            userCode: device.user_code,
            verificationUri: device.verification_uri,
            expiresIn: device.expires_in,
            interval: device.interval,
            expiresAt: Date.now() + device.expires_in * 1000,
        });
    } catch (error: unknown) {
        return NextResponse.json(
            { error: getErrorMessage(error) },
            { status: 500 },
        );
    }
}

export const POST = apiRoute(handlePOST, { personalOnly: true });
