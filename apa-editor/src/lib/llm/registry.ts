/**
 * registry.ts — Registro central de providers LLM.
 *
 * Para agregar un nuevo provider:
 * 1. Crear src/lib/llm/providers/mi-provider.ts con la clase + miProviderDefinition export
 * 2. Agregar el ID al array PROVIDER_IDS y la definition al PROVIDER_REGISTRY abajo
 *
 * Eso es todo — factory, tipos y rutas se actualizan automáticamente.
 */
import type { LLMProvider } from './types';

export interface ProviderDefinition {
    /** Stable string ID — usado en el body del request y en localStorage */
    readonly id: string;
    /** Label para la UI */
    readonly label: string;
    /**
     * Extrae la config específica del provider desde el body crudo del request.
     * Llamado en las API routes (server-side).
     */
    extractConfig(body: Record<string, unknown>): Record<string, unknown>;
    /**
     * Instancia el LLMProvider usando la config extraída por extractConfig.
     * También acepta el flat LLMProviderConfig legacy (todos los campos).
     */
    instantiate(config: Record<string, unknown>): LLMProvider;
}

// ── Imports de cada provider ──────────────────────────────────────────────────
// Al agregar un nuevo provider, solo hay que añadir el import y el entry abajo.

import { geminiRestDefinition } from './providers/gemini-rest';
import { geminiCliDefinition } from './providers/gemini-cli';
import { githubCopilotDefinition } from './providers/github-copilot';
import { claudeCodeDefinition } from './providers/claude-code';
import { zaiDefinition } from './providers/zai';
import { openaiCodexDefinition } from './providers/openai-codex';
import { ollamaDefinition } from './providers/ollama';
import { deepseekDefinition } from './providers/deepseek';
import { openaiApiDefinition, anthropicApiDefinition } from './providers/official-api';

/**
 * Array central de providers disponibles.
 * El primer elemento es el provider por defecto (gemini-api).
 */
export const PROVIDER_REGISTRY: ProviderDefinition[] = [
    geminiRestDefinition,
    geminiCliDefinition,
    githubCopilotDefinition,
    claudeCodeDefinition,
    zaiDefinition,
    openaiCodexDefinition,
    ollamaDefinition,
    deepseekDefinition,
    openaiApiDefinition,
    anthropicApiDefinition,
];

/**
 * IDs de providers disponibles.
 * Único lugar donde se define este tipo — las rutas y page.tsx lo importan.
 */
export const PROVIDER_IDS = [
    'gemini-api',
    'gemini-cli',
    'github-copilot',
    'claude-code',
    'zai',
    'openai-codex',
    'ollama',
    'deepseek',
    'openai-api',
    'anthropic-api',
] as const;

export type AiProviderId = typeof PROVIDER_IDS[number];

/** Retorna la definición del provider por ID, o gemini-api como default. */
export function getProvider(id: string | undefined): ProviderDefinition {
    return PROVIDER_REGISTRY.find(p => p.id === id) ?? geminiRestDefinition;
}
