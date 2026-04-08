/**
 * Módulo de caché para secciones estáticas del system prompt.
 * Inspirado en el patrón systemPromptSection() de Claude Code.
 *
 * Las secciones estáticas (reglas APA 7, sintaxis de operaciones, catálogo de
 * tipos de bloque) son idénticas en cada request de la misma sesión del servidor.
 * Cachearlas evita reconstruir ~3000 chars de texto en cada llamada.
 */

let staticBaseCache: string | null = null;

/**
 * Devuelve el prompt base estático desde caché, construyéndolo la primera vez.
 * @param builder Función que construye el string estático (se llama solo una vez).
 */
export function getStaticPromptBase(builder: () => string): string {
    if (staticBaseCache === null) {
        staticBaseCache = builder();
    }
    return staticBaseCache;
}

/**
 * Invalida la caché del prompt estático.
 * Llamar cuando los skills se recarguen o al detectar cambios en archivos .md.
 */
export function invalidateStaticPromptCache(): void {
    staticBaseCache = null;
}
