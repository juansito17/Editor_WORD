import type { LLMMessage } from '@/lib/llm/types';
import { getModelCapabilities } from '@/lib/llm/capabilities';
import type { MediaAttachment } from './types';
import { readMedia, MediaError } from './store';
import { projectAttachmentNote } from './projectOverview';

export { messageImages, attachLegacyImages } from './messageImages';
/** Token a Figure/HeaderImage src uses to place an image extracted from a DOCX attachment. */
export function docImageToken(documentId: string, number: number): string {
    return `__DOC_IMAGE_${documentId.slice(0, 8)}_${number}__`;
}

/** Token a Figure/HeaderImage src uses to place an image attached directly to the chat. */
export function chatImageToken(imageId: string): string {
    return `__CHAT_IMAGE_${imageId.slice(0, 8)}__`;
}

function chatImageNote(attachment: MediaAttachment): string {
    const token = chatImageToken(attachment.id);
    return `\n[Imagen adjunta ${attachment.name}; token ${token}. Para colocarla en el documento crea un bloque Figure (o HeaderImage para el encabezado) con metadata.src igual a ese token, que el sistema reemplaza por la imagen real: {"type":"Figure","metadata":{"src":"${token}"}}. Sin ese src la figura queda vacía.]\n`;
}

function documentImagesNote(attachment: MediaAttachment): string {
    const images = attachment.images ?? [];
    const first = docImageToken(attachment.id, images[0].number);
    return `[Este DOCX contiene ${images.length} imagen(es), marcadas en el texto como [Imagen N]. Para ver su contenido usa view_attachment_images(id, números). Para colocar una en el documento crea un bloque Figure (o HeaderImage para el encabezado) con metadata.src igual a su token, que el sistema reemplaza por la imagen real: ${images.map(image => `Imagen ${image.number} → ${docImageToken(attachment.id, image.number)}`).join('; ')}. Ejemplo: {"type":"Figure","metadata":{"src":"${first}"}}. Declara leyenda y nota en metadata.presentation solo si corresponden.]
`;
}

export async function prepareMediaMessages(messages: LLMMessage[], provider: string, model: string, endpoint?: string): Promise<LLMMessage[]> {
    const capabilities = getModelCapabilities(provider, model, endpoint);
    let nativeBytes = 0;
    const prepared = await Promise.all(messages.map(async message => {
        const attachments = await Promise.all((message.attachments ?? []).map(async reference => {
            if (reference.id) {
                const { attachment, bytes } = await readMedia(reference.id);
                // A project is read file by file with tools; its ZIP never goes to the model.
                return attachment.kind === 'project' ? attachment : { ...attachment, data: bytes.toString('base64') };
            }
            if (reference.kind !== 'image' || !reference.data) throw new MediaError('Adjunto sin referencia persistente.');
            if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(reference.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(reference.data) || reference.data.length > 14 * 1024 * 1024) throw new MediaError('Imagen no válida.', 415);
            return reference;
        }));
        let content = message.content;
        const native: MediaAttachment[] = [];
        for (const attachment of attachments) {
            if (attachment.kind === 'project') {
                content += projectAttachmentNote(attachment);
            } else if (attachment.kind === 'document' || attachment.kind === 'text') {
                // Explicit sections retain coverage and are addressable by the model.
                const text = attachment.extractedText ?? '';
                const segments = text.match(/[\s\S]{1,12000}/g) ?? [];
                content += `\n[Archivo ${attachment.name}; id=${attachment.id}; ${text.length} caracteres; ${segments.length} fragmentos de hasta 12000 caracteres${attachment.kind === 'document' ? '; convertido a Markdown, ecuaciones en LaTeX ($…$ en línea, $$…$$ en bloque)' : ''}]\n`;
                if (attachment.images?.length) content += documentImagesNote(attachment);
                if (text.length <= 24000) content += segments.map((segment, index) => `[fragmento ${index + 1}/${segments.length}]\n${segment}`).join('\n');
                else content += 'El contenido completo está disponible mediante read_attachment(id, fragment). Consulta los fragmentos necesarios y declara qué cobertura leíste. No afirmes haber leído los fragmentos restantes.';
            } else {
                if (!capabilities.input.includes(attachment.kind as 'image' | 'pdf' | 'audio' | 'video')) throw new MediaError(`${provider}/${model} no admite ${attachment.kind}. Cambia de proveedor/modelo manualmente.`, 422);
                if (attachment.size > 20 * 1024 * 1024) throw new MediaError('El adjunto supera el límite de entrada del editor.', 413);
                if (attachment.kind === 'image' && attachment.id) content += chatImageNote(attachment);
                native.push(attachment);
                nativeBytes += attachment.data ? Math.ceil(attachment.data.length * 0.75) : attachment.size;
            }
        }
        return { ...message, content, attachments: native };
    }));
    const max = provider === 'gemini-api' || provider === 'gemini-cli' ? 14 * 1024 * 1024 : 20 * 1024 * 1024;
    if (nativeBytes > max) throw new MediaError(`Los adjuntos del historial exceden el límite conjunto de ${Math.floor(max / 1024 / 1024)} MB para ${provider}. Inicia una conversación nueva o quita archivos.`, 413);
    return prepared;
}

export async function readAttachmentFragment(id: string, fragment: number) {
    const { attachment } = await readMedia(id);
    if (!['document', 'text'].includes(attachment.kind)) throw new MediaError('Este adjunto se envía nativamente; no contiene fragmentos de texto.', 422);
    const text = attachment.extractedText ?? '';
    const count = Math.max(1, Math.ceil(text.length / 12000));
    if (!Number.isInteger(fragment) || fragment < 1 || fragment > count) throw new MediaError(`Fragmento inválido. Rango: 1 a ${count}.`);
    return { id, name: attachment.name, fragment, fragments: count, startCharacter: (fragment - 1) * 12000, endCharacter: Math.min(fragment * 12000, text.length), totalCharacters: text.length, text: text.slice((fragment - 1) * 12000, fragment * 12000) };
}
