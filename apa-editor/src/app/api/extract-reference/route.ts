import { NextRequest, NextResponse } from 'next/server';
import {
  extractDoi,
  resolveDoi,
  buildApaFromCrossRef,
  extractPdfText,
  fetchUrlText,
  isSsrfBlocked,
} from '@/lib/referenceTools';
import { apiRoute } from '@/lib/auth/apiRoute';

export const runtime = 'nodejs';
export const maxDuration = 30;

async function handlePOST(req: NextRequest) {
  const ct = req.headers.get('content-type') ?? '';

  // ── Caso 1: Upload de PDF ──────────────────────────────────────────────────
  if (ct.includes('multipart/form-data')) {
    const form = await req.formData();
    const file = form.get('file');

    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: 'No se recibió ningún archivo PDF.' }, { status: 400 });
    }

    const mimeType = (file as File).type;
    if (mimeType !== 'application/pdf') {
      return NextResponse.json({ error: 'Solo se aceptan archivos PDF.' }, { status: 400 });
    }

    const maxSizeMb = 20;
    if ((file as File).size > maxSizeMb * 1024 * 1024) {
      return NextResponse.json({ error: `El archivo supera el límite de ${maxSizeMb} MB.` }, { status: 400 });
    }

    const arrayBuffer = await (file as File).arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const text = await extractPdfText(buffer);

    if (!text.trim()) {
      return NextResponse.json({ error: 'No se pudo extraer texto del PDF. Es posible que sea un PDF escaneado sin OCR.' }, { status: 422 });
    }

    return NextResponse.json({
      type: 'pdf',
      filename: (file as File).name,
      text,
      charCount: text.length,
    });
  }

  // ── Caso 2: DOI o URL en JSON ─────────────────────────────────────────────
  let body: Record<string, string>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido. Se esperaba JSON o multipart/form-data.' }, { status: 400 });
  }

  const { doi: rawDoi, url: rawUrl } = body;

  if (rawDoi) {
    const doi = extractDoi(rawDoi) ?? rawDoi.trim();
    try {
      const resolved = await resolveDoi(doi);
      const apa = buildApaFromCrossRef(resolved.raw!);
      return NextResponse.json({ type: 'doi', doi, reference: apa, metadata: resolved });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `No se pudo resolver el DOI: ${msg}` }, { status: 502 });
    }
  }

  if (rawUrl) {
    if (isSsrfBlocked(rawUrl)) {
      return NextResponse.json({ error: 'URL no permitida.' }, { status: 400 });
    }
    // Intentar detectar DOI en la URL primero
    const doi = extractDoi(rawUrl);
    if (doi) {
      try {
        const resolved = await resolveDoi(doi);
        const apa = buildApaFromCrossRef(resolved.raw!);
        return NextResponse.json({ type: 'doi', doi, reference: apa, metadata: resolved });
      } catch {
        // Si falla el DOI, caer al fetch normal
      }
    }
    try {
      const { text, title } = await fetchUrlText(rawUrl);
      return NextResponse.json({ type: 'url', url: rawUrl, title, text });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `No se pudo acceder a la URL: ${msg}` }, { status: 502 });
    }
  }

  return NextResponse.json({ error: 'Se requiere un campo "doi", "url" o un archivo PDF.' }, { status: 400 });
}

export const POST = apiRoute(handlePOST);
