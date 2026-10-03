import { PROVIDER_IDS } from '@/lib/llm/registry';
import { discoverOllamaCapabilities } from '@/lib/llm/catalogDiscovery';
import { isChatModelId } from '@/lib/llm/catalogDiscovery';
import { prepareMediaMessages } from './messages';
import { attachLegacyImages } from './messageImages';
import { MediaError } from './store';
import { selectedProviderModel } from '@/lib/llm/modelSelection';
export async function preflightChatMedia(body: Record<string, any>) {
    const provider = body.provider || 'gemini-api';
    if (!(PROVIDER_IDS as readonly string[]).includes(provider)) throw new MediaError('Proveedor desconocido. Selecciona un proveedor manualmente.', 422);
    const model = selectedProviderModel(provider, body);
    if (provider === 'zai' && body.zaiEndpointId && !['zai-global', 'zai-cn', 'zai-coding-global', 'zai-coding-cn'].includes(body.zaiEndpointId)) throw new MediaError('Endpoint Z.ai inválido.', 422);
    if (!isChatModelId(model)) throw new MediaError('Selecciona un modelo de chat. Los modelos de medios se configuran en Archivos y medios.', 422);
    if (provider === 'gemini-api' && body.nativeWebSearchEnabled && !/^gemini-3[.-]/.test(model)) throw new MediaError('La búsqueda nativa con herramientas del editor requiere Gemini 3. Cambia el modelo manualmente.', 422);
    if (provider === 'zai' && body.zaiEndpointId?.includes('coding') && model === 'glm-5.3-flashx') throw new MediaError('FlashX no está disponible mediante el endpoint Coding. Cambia el modelo o el endpoint manualmente.', 422);
    if (provider === 'ollama') {
        try { await discoverOllamaCapabilities(model || 'llama3.3', body.ollamaBaseUrl); }
        catch (error) { throw new MediaError((error as Error).message, 422); }
    }
    if (body.attachments && (!Array.isArray(body.attachments) || body.attachments.length > 20)) throw new MediaError('Máximo 20 adjuntos por mensaje.', 413);
    const history = Array.isArray(body.history) ? body.history : [];
    if (history.length > 2000) throw new MediaError('Historial demasiado largo.', 413);
    for (const item of [...history, body]) {
        if (!item || typeof item !== 'object' || item.attachments && (!Array.isArray(item.attachments) || item.attachments.length > 20 || item.attachments.some((file: any) => !file || typeof file.id !== 'string')) || item.images && !Array.isArray(item.images)) throw new MediaError('Adjuntos del historial inválidos.');
    }
    const inputs = [...history.map((item: any) => ({ ...item, content: typeof item.content === 'string' ? item.content : '', attachments: [...(item.attachments ?? []), ...(item.images ?? []).map((image: any) => ({ ...image, kind: 'image', id: '', name: image.name || 'imagen', size: 0 }))] })), { role: 'user' as const, content: body.message || 'Analiza los archivos adjuntos.', attachments: body.attachments }];
    await prepareMediaMessages(attachLegacyImages(inputs, body.chatImage), provider, model, provider === 'ollama' ? body.ollamaBaseUrl : body.zaiEndpointId);
}
