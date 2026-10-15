import { NextResponse } from 'next/server';
import { clearCache } from '@/lib/cacheManager';
import { apiRoute } from '@/lib/auth/apiRoute';

async function handlePOST() {
    try {
        await clearCache();
        return NextResponse.json({ ok: true, message: 'Cache limpiado correctamente.' });
    } catch {
        return NextResponse.json({ ok: false, error: 'No se pudo limpiar el cache.' }, { status: 500 });
    }
}

export const POST = apiRoute(handlePOST, { personalOnly: true });
