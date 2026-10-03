import { MEDIA_MODELS, type MediaOperation } from './types';
import { selectedAccess } from './selectedAccess';
import { executeMediaJob, reserveMediaJob, type MediaJobRequest } from './jobs';
import { MediaError } from './store';

export async function startSelectedMediaJob(config: Record<string, any>, args: Record<string, any>, attachmentIds: string[], schedule: (run: () => Promise<void>) => void) {
    const access = selectedAccess(config.provider, config);
    const operation = args.operation as MediaOperation;
    if (!access.mediaProvider || !access.operations.includes(operation)) throw new MediaError('El acceso seleccionado no permite esta operación. La solicitud se conserva; cambia de acceso manualmente.', 422);
    const inputIds = args.inputIds ?? [];
    if (!Array.isArray(inputIds) || inputIds.some(id => typeof id !== 'string' || !attachmentIds.includes(id))) throw new MediaError('Usa únicamente archivos adjuntos a esta conversación.', 422);
    const input: MediaJobRequest = {
        provider: access.mediaProvider, accessProvider: access.mediaProvider,
        model: MEDIA_MODELS[access.mediaProvider][operation]![0], operation,
        prompt: args.prompt ?? '', inputIds,
        generationKey: access.mediaProvider === 'openai-api' ? config.openaiApiKey : config.apiKey,
    };
    const { job, created } = await reserveMediaJob(input);
    if (created) schedule(async () => { await executeMediaJob(job.id, input); });
    return job;
}
