import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

import {
    DEEPSEEK_AI_SDK_MIGRATION_TARGET,
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_MODEL_CATALOG,
    type DeepSeekModelId,
} from './deepseek';
import { normalizeDeepSeekModelId } from '../modelCatalog';

export interface DeepSeekAiSdkConfig {
    apiKey?: string;
    model?: DeepSeekModelId;
}

export function createDeepSeekAiSdkLanguageModel(config: DeepSeekAiSdkConfig = {}) {
    const apiKey = config.apiKey?.trim() || process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
        throw new Error('DEEPSEEK_API_KEY no configurada. Anade tu API key de DeepSeek en Configuracion o .env.local.');
    }

    const modelId = normalizeDeepSeekModelId(config.model ?? DEEPSEEK_DEFAULT_MODEL);
    const modelInfo = DEEPSEEK_MODEL_CATALOG[modelId];
    const provider = createOpenAICompatible({
        name: 'deepseek',
        apiKey,
        baseURL: DEEPSEEK_AI_SDK_MIGRATION_TARGET.baseURL,
    });

    return provider.chatModel(modelInfo.apiModel);
}

export function getDeepSeekAiSdkMigrationPlan() {
    return {
        ...DEEPSEEK_AI_SDK_MIGRATION_TARGET,
        defaultModel: DEEPSEEK_DEFAULT_MODEL,
        supportedModels: Object.keys(DEEPSEEK_MODEL_CATALOG),
    };
}
