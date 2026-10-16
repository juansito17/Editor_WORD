import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import type { DocumentImage } from './documentImagesTool';
import { readMedia } from '@/lib/media/store';
import { docImageToken } from '@/lib/media/messages';
import type { MediaAttachment } from '@/lib/media/types';

/**
 * Images embedded in a DOCX chat attachment are stored as their own media files
 * (see saveDocumentImage in media/store.ts). The model sees them on request with
 * view_attachment_images and places them with a Figure/HeaderImage whose src is
 * the token __DOC_IMAGE_<first 8 chars of the document id>_<image number>__; the
 * token stays in the blocks while the agent works and is replaced by the image
 * data just before the document is returned.
 */

export const VIEW_ATTACHMENT_IMAGES_TOOL = 'view_attachment_images';
const MAX_IMAGES_PER_CALL = 4;
const TOKEN = /^__DOC_IMAGE_([a-f0-9]{8})_(\d+)__$/;
const CHAT_TOKEN = /^__CHAT_IMAGE_([a-f0-9]{8})__$/;

export const viewAttachmentImagesDeclaration: ToolDeclaration = {
    name: VIEW_ATTACHMENT_IMAGES_TOOL,
    description: 'Muestra el contenido visual de imágenes que vienen dentro de un archivo DOCX adjunto al chat (en su texto aparecen como [Imagen N]). Úsala cuando el usuario pregunte qué muestran o antes de colocarlas en el documento si necesitas saber cuál es cuál. '
        + `Máximo ${MAX_IMAGES_PER_CALL} imágenes por llamada; llegan en el siguiente mensaje.`,
    parameters: {
        type: 'object',
        properties: {
            id: { type: 'string', description: 'id del archivo DOCX adjunto.' },
            images: { type: 'array', items: { type: 'integer' }, description: 'Números N de las imágenes ([Imagen N]) que quieres ver.' },
        },
        required: ['id', 'images'],
    },
};

/** The DOCX attachments of this conversation, read from the server's own metadata. */
async function conversationDocuments(attachmentIds: string[]): Promise<MediaAttachment[]> {
    const documents = await Promise.all([...new Set(attachmentIds)].map(id => readMedia(id).then(({ attachment }) => attachment, () => null)));
    return documents.filter((doc): doc is MediaAttachment => doc?.kind === 'document' && !!doc.images?.length);
}

export async function runViewAttachmentImagesTool(call: ToolCall, attachmentIds: string[], maxInputBytes: number): Promise<{ result: string; images: DocumentImage[] }> {
    const id = typeof call.args?.id === 'string' ? call.args.id.trim() : '';
    const document = (await conversationDocuments(attachmentIds)).find(doc => doc.id === id || (id.length >= 8 && doc.id.startsWith(id)));
    if (!document) return { result: 'Error: ese id no corresponde a un DOCX con imágenes adjunto a esta conversación.', images: [] };
    const requested = Array.isArray(call.args?.images) ? call.args.images : [];
    const numbers = [...new Set(requested.map(Number).filter(Number.isInteger))] as number[];
    if (!numbers.length) return { result: 'Error: indica en "images" al menos un número de imagen.', images: [] };

    const images: DocumentImage[] = [];
    const attached: string[] = [];
    const skipped: string[] = [];
    let budget = maxInputBytes;
    for (const number of numbers) {
        const entry = document.images!.find(image => image.number === number);
        if (!entry) { skipped.push(`Imagen ${number} no existe (hay ${document.images!.length})`); continue; }
        if (images.length >= MAX_IMAGES_PER_CALL) { skipped.push(`Imagen ${number} supera el máximo de ${MAX_IMAGES_PER_CALL} por llamada`); continue; }
        const { bytes } = await readMedia(entry.id).catch(() => ({ bytes: null }));
        if (!bytes) { skipped.push(`Imagen ${number} ya no está almacenada`); continue; }
        if (bytes.length > budget) { skipped.push(`Imagen ${number} es demasiado grande para enviarla`); continue; }
        budget -= bytes.length;
        images.push({ data: bytes.toString('base64'), mimeType: entry.mimeType });
        attached.push(`Imagen ${number}${entry.alt ? ` (${entry.alt.slice(0, 80)})` : ''} → ${docImageToken(document.id, number)}`);
    }
    const lines = [
        attached.length ? `Se adjuntan ${attached.length} imagen(es) de ${document.name} en el siguiente mensaje, en este orden: ${attached.join('; ')}.` : 'No se adjuntó ninguna imagen.',
        ...(skipped.length ? [`Omitidas: ${skipped.join('; ')}.`] : []),
    ];
    return { result: attached.length ? lines.join('\n') : `Error: ${lines.join(' ')}`, images };
}

function isImageBlock(block: any): boolean {
    return (block?.type === 'Figure' || block?.type === 'HeaderImage') && typeof block.metadata?.src === 'string';
}

/**
 * Replaces __DOC_IMAGE_…__ and __CHAT_IMAGE_…__ srcs with the image data. Only images of
 * files attached to this conversation resolve; an unknown token is left as is.
 */
export async function resolveDocImageTokens(blocks: any[], attachmentIds: string[]): Promise<any[]> {
    const isToken = (src: string) => TOKEN.test(src) || CHAT_TOKEN.test(src);
    if (!blocks.some(block => isImageBlock(block) && isToken(block.metadata.src))) return blocks;
    const ids = [...new Set(attachmentIds)];
    const attachments = (await Promise.all(ids.map(id => readMedia(id).then(({ attachment }) => attachment, () => null)))).filter((item): item is MediaAttachment => !!item);
    const documents = attachments.filter(doc => doc.kind === 'document' && !!doc.images?.length);
    const chatImages = attachments.filter(image => image.kind === 'image');
    const cache = new Map<string, string | null>();
    const dataUrl = (id: string, mimeType: string) => readMedia(id).then(({ bytes }) => `data:${mimeType};base64,${bytes.toString('base64')}`, () => null);
    const resolve = async (token: string): Promise<string | null> => {
        if (cache.has(token)) return cache.get(token)!;
        let src: string | null = null;
        const chat = CHAT_TOKEN.exec(token);
        if (chat) {
            const matches = chatImages.filter(image => image.id.startsWith(chat[1]));
            if (matches.length === 1) src = await dataUrl(matches[0].id, matches[0].mimeType);
        } else {
            const [, prefix, number] = TOKEN.exec(token)!;
            const matches = documents.filter(doc => doc.id.startsWith(prefix));
            const entry = matches.length === 1 ? matches[0].images!.find(image => image.number === Number(number)) : undefined;
            if (entry) src = await dataUrl(entry.id, entry.mimeType);
        }
        cache.set(token, src);
        return src;
    };
    return Promise.all(blocks.map(async block => {
        if (!isImageBlock(block) || !isToken(block.metadata.src)) return block;
        const src = await resolve(block.metadata.src);
        return src ? { ...block, metadata: { ...block.metadata, src } } : block;
    }));
}
