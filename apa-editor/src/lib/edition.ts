/**
 * Which build of the editor this is.
 *
 * - `personal` (default): a single user on their own machine. Every provider is available,
 *   including those that reuse a personal subscription (Codex, Copilot, Claude Code, Gemini CLI).
 * - `commercial`: a hosted service with user accounts. Only providers reached through an
 *   official API with an API key are offered; the others reuse a subscription whose terms do
 *   not cover serving third parties, or read credentials from the server's own disk.
 *
 * The value is `NEXT_PUBLIC_APA_EDITOR_EDITION`, so server and browser read the same setting.
 * Next.js inlines it at build time: change it, then rebuild.
 */
export type Edition = 'personal' | 'commercial';

export function getEdition(): Edition {
    return process.env.NEXT_PUBLIC_APA_EDITOR_EDITION?.trim().toLowerCase() === 'commercial' ? 'commercial' : 'personal';
}

export function isCommercialEdition(): boolean {
    return getEdition() === 'commercial';
}

/**
 * Where the editor is. The commercial edition shows its landing page at `/` and the editor at
 * `/editor` (src/proxy.ts rewrites both); the personal edition opens the editor at `/`.
 */
export function editorPath(): '/' | '/editor' {
    return isCommercialEdition() ? '/editor' : '/';
}

/** Providers reached with an API key through the vendor's official, documented API. */
export const COMMERCIAL_PROVIDER_IDS: readonly string[] = ['gemini-api', 'zai', 'deepseek', 'openai-api', 'anthropic-api'];

export function isProviderAvailable(id: string): boolean {
    return !isCommercialEdition() || COMMERCIAL_PROVIDER_IDS.includes(id);
}

/** The provider to fall back to when a stored choice is not available in this edition. */
export const DEFAULT_PROVIDER_ID = 'gemini-api' as const;

/** Thrown when a route or provider of the personal edition is reached in the commercial one. */
export class EditionFeatureUnavailableError extends Error {
    constructor(feature: string) {
        super(`${feature} no está disponible en esta edición.`);
    }
}

/** 404 for routes that only exist in the personal edition; null when the route may run. */
export function personalOnlyRoute(): Response | null {
    if (!isCommercialEdition()) return null;
    return Response.json({ error: 'No disponible en esta edición.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Called where a subscription-based client is built (Gemini CLI OAuth, Claude Code, Copilot):
 * the commercial edition fails closed even when a code path skips the provider registry.
 */
export function assertPersonalEdition(feature: string): void {
    if (isCommercialEdition()) throw new EditionFeatureUnavailableError(feature);
}
