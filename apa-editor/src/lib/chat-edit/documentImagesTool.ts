import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import { formatBlockHandle } from '@/lib/blockIds';

export const VIEW_DOCUMENT_IMAGES_TOOL = 'view_document_images';
const MAX_IMAGES_PER_CALL = 4;
/** Formats every vision provider accepts; SVG and others are not sent. */
const VISION_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

export interface DocumentImage { data: string; mimeType: string }

function isImageBlock(block: any): boolean {
    return (block?.type === 'Figure' || block?.type === 'HeaderImage') && typeof block.metadata?.src === 'string';
}

function parseDataUrl(src: string): DocumentImage | null {
    const match = src.match(/^data:([^;,]+);base64,([^]+)$/);
    return match ? { mimeType: match[1].toLowerCase(), data: match[2] } : null;
}

function describeImageBlock(block: any, index: number): string {
    const caption = block.metadata?.presentation?.caption;
    const title = typeof caption?.title === 'string' ? caption.title
        : typeof block.metadata?.caption === 'string' ? block.metadata.caption : '';
    const handle = formatBlockHandle(block);
    return `[${index}]${handle ? ` ${handle}` : ''} ${block.type}${title ? `: ${title.slice(0, 120)}` : ''}`;
}

/** Indices of the image blocks whose pixels can be shown to the model. */
export function documentImageIndices(blocks: any[]): number[] {
    return blocks.flatMap((block, index) => isImageBlock(block) && block.metadata.src.startsWith('data:') ? [index] : []);
}

export function viewDocumentImagesDeclaration(blocks: any[]): ToolDeclaration {
    const listing = documentImageIndices(blocks).map(index => describeImageBlock(blocks[index], index)).join('; ');
    return {
        name: VIEW_DOCUMENT_IMAGES_TOOL,
        description: 'Muestra el contenido visual de imágenes que ya están en el documento (bloques Figure o HeaderImage). En el contexto esas imágenes aparecen solo como __EXISTING_IMG_N__ con su leyenda; usa esta herramienta cuando el usuario pregunte qué muestra una imagen, figura, gráfica o logo, o cuando revises que la leyenda, la nota o el texto que la comenta correspondan a su contenido. '
            + `Máximo ${MAX_IMAGES_PER_CALL} imágenes por llamada. Las imágenes llegan en el siguiente mensaje. Imágenes disponibles al empezar: ${listing || 'ninguna'}. Las figuras que generes con chart-request en esta tarea también se pueden ver por su índice de bloque, que informa edit_document.`,
        parameters: {
            type: 'object',
            properties: {
                indices: { type: 'array', items: { type: 'integer' }, description: 'Índices de bloque de las imágenes que quieres ver.' },
            },
            required: ['indices'],
        },
    };
}

/** Collects the requested images for the next model turn; the text result summarizes what was attached. */
export function runViewDocumentImagesTool(call: ToolCall, blocks: any[], maxInputBytes: number): { result: string; images: DocumentImage[] } {
    const requested = Array.isArray(call.args?.indices) ? call.args.indices : [];
    const indices = [...new Set(requested.map(Number).filter(Number.isInteger))];
    if (!indices.length) return { result: 'Error: indica en "indices" al menos un índice de bloque Figure o HeaderImage.', images: [] };

    const images: DocumentImage[] = [];
    const attached: string[] = [];
    const skipped: string[] = [];
    let budget = maxInputBytes;
    for (const index of indices) {
        const block = blocks[index];
        if (!isImageBlock(block)) { skipped.push(`[${index}] no es un bloque de imagen`); continue; }
        if (images.length >= MAX_IMAGES_PER_CALL) { skipped.push(`[${index}] supera el máximo de ${MAX_IMAGES_PER_CALL} por llamada`); continue; }
        const image = parseDataUrl(block.metadata.src);
        if (!image) { skipped.push(`[${index}] la imagen no está incrustada en el documento`); continue; }
        if (!VISION_MIME_TYPES.has(image.mimeType)) { skipped.push(`[${index}] formato ${image.mimeType} no admitido`); continue; }
        const bytes = Math.floor(image.data.length * 3 / 4);
        if (bytes > budget) { skipped.push(`[${index}] demasiado grande para enviarla`); continue; }
        budget -= bytes;
        images.push({ ...image, mimeType: image.mimeType === 'image/jpg' ? 'image/jpeg' : image.mimeType });
        attached.push(describeImageBlock(block, index));
    }

    const lines = [
        attached.length ? `Se adjuntan ${attached.length} imagen(es) en el siguiente mensaje, en este orden: ${attached.join('; ')}.` : 'No se adjuntó ninguna imagen.',
        ...(skipped.length ? [`Omitidas: ${skipped.join('; ')}.`] : []),
    ];
    return { result: attached.length ? lines.join('\n') : `Error: ${lines.join(' ')}`, images };
}
