import { NextResponse } from 'next/server';

import { requestGitHubCopilotDeviceCode } from '@/lib/githubCopilotAuth';

export async function POST() {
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
    } catch (error: any) {
        return NextResponse.json(
            { error: error?.message ?? 'No se pudo iniciar el login con GitHub.' },
            { status: 500 },
        );
    }
}
