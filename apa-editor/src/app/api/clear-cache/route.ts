import { NextResponse } from 'next/server';
import { clearCache } from '@/lib/cacheManager';

export async function POST() {
    try {
        await clearCache();
        return NextResponse.json({ ok: true, message: 'Cache limpiado correctamente.' });
    } catch {
        return NextResponse.json({ ok: false, error: 'No se pudo limpiar el cache.' }, { status: 500 });
    }
}
