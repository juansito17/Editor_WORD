import { NextResponse } from 'next/server';
import { GEMINI_REST_MODEL_OPTIONS } from '@/lib/llm/modelCatalog';

export const runtime = 'nodejs';

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => ({})) as { apiKey?: string };
        const apiKey = (body.apiKey?.trim() || process.env.GEMINI_API_KEY || '').trim();

        if (!apiKey) {
            return NextResponse.json({ models: [...GEMINI_REST_MODEL_OPTIONS] });
        }

        const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`;
        const res = await fetch(url, {
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-store',
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => null);
            return NextResponse.json({
                models: [...GEMINI_REST_MODEL_OPTIONS],
                warning: errData?.error?.message ?? `Error HTTP ${res.status} al consultar modelos de Gemini`,
            });
        }

        const data = (await res.json()) as {
            models?: Array<{
                name?: string;
                displayName?: string;
                supportedGenerationMethods?: string[];
            }>;
        };

        const discovered: string[] = [];
        if (Array.isArray(data.models)) {
            for (const item of data.models) {
                if (!item.name) continue;
                const methods = item.supportedGenerationMethods ?? [];
                // Only models supporting content generation (text/multimodal chat)
                if (methods.length === 0 || methods.includes('generateContent')) {
                    const cleanName = item.name.replace(/^models\//, '');
                    // Exclude embedding, aqa, and image-only endpoints from chat select
                    if (
                        !cleanName.includes('embedding') &&
                        !cleanName.includes('aqa') &&
                        !cleanName.includes('imagen') &&
                        !cleanName.includes('text-embedding')
                    ) {
                        discovered.push(cleanName);
                    }
                }
            }
        }

        const allModels = Array.from(new Set([...discovered, ...GEMINI_REST_MODEL_OPTIONS]));
        return NextResponse.json({ models: allModels.length > 0 ? allModels : [...GEMINI_REST_MODEL_OPTIONS] });
    } catch (error) {
        return NextResponse.json({
            models: [...GEMINI_REST_MODEL_OPTIONS],
            warning: error instanceof Error ? error.message : String(error),
        });
    }
}
