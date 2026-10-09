import { verifyUrls, resolveDoi, buildApaFromCrossRef } from '@/lib/referenceTools';
import { extractRelevantPassages } from '@/lib/searchService';
import { warn, info } from '@/lib/logger';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

type ToolCallLike = {
    name: string;
    args: Record<string, unknown>;
};

type SendProgress = (data: object) => Promise<void>;

type AddStep = (chain: any, step: any) => unknown;

type ReferenceToolDeps = {
    chain?: any;
    addStep: AddStep;
    send: SendProgress;
    extractRefUrls: (blocks: any[]) => string[];
    detectClaimMismatch: (
        referenceText: string,
        pageTitle: string,
        pageSiteName?: string,
        resolvedDomain?: string,
    ) => string;
    citationStyle?: CitationStyle;
};

export async function runLinkConnectivityTool(
    call: ToolCallLike,
    blocks: any[],
    deps: ReferenceToolDeps,
): Promise<string> {
    const { chain, addStep, send, extractRefUrls } = deps;
    const styleProfile = getCitationStyleProfile(deps.citationStyle);
    await send({ status: 'verifying' });
    try {
        const urlsArg = Array.isArray(call.args.urls)
            ? (call.args.urls as unknown[])
                .map(url => typeof url === 'string' ? url.trim() : '')
                .filter(url => url.startsWith('http://') || url.startsWith('https://'))
            : [];
        const urlsToCheck = Array.from(new Set(
            call.name === 'audit_all_links' ? extractRefUrls(blocks) : urlsArg,
        ));

        if (urlsToCheck.length === 0) {
            await send({ status: 'thinking' });
            return call.name === 'check_link_connectivity'
                ? 'No pasaste URLs en el llamado a check_link_connectivity.'
                : 'No se encontraron URLs en los bloques de Referencia del documento actual.';
        }
        if (chain) {
            const label = call.name === 'check_link_connectivity'
                ? `Verificando ${urlsToCheck.length} enlace${urlsToCheck.length > 1 ? 's' : ''} puntual${urlsToCheck.length > 1 ? 'es' : ''}`
                : `Auditoría global: verificando ${urlsToCheck.length} enlaces`;
            const hostnames = urlsToCheck.slice(0, 3).map(url => {
                try { return new URL(url).hostname; } catch { return url; }
            });
            const verifyStep = addStep(chain, {
                phase: 'execute',
                label,
                detail: urlsArg.length === 0 ? 'Extracción automática de todo el documento. ' + hostnames.join(', ') : hostnames.join(', '),
                toolName: call.name,
                status: 'running',
            });
            await send({ reasoning_step: verifyStep });
        }
        const results = await verifyUrls(urlsToCheck);
        const lines = results.map(result =>
            result.alive
                ? `✅ ${result.url} → HTTP ${result.status} (activa o accesible)`
                : result.uncertain
                    ? `⚠️ ${result.url} → ${result.error ?? 'No verificable automáticamente'}`
                    : `❌ ${result.url} → ${result.error ?? `HTTP ${result.status}`} (inactiva)`,
        );
        await send({ status: 'thinking' });
        return [
            'VERIFICACIÓN REAL DE URL/DOI (comprobadas mediante HTTP — distingue activas, inactivas y casos no verificables automáticamente):',
            `ALCANCE: esta herramienta solo confirma conectividad. No valida formato ${styleProfile.label}, metadatos bibliográficos ni que la página corresponda semánticamente con la referencia.`,
            lines.join('\n'),
            '\nSIGUIENTE DECISIÓN DEL MODELO: la conectividad es evidencia limitada. Una URL/DOI marcada con ❌ o ⚠️ puede revisarse, conservarse, sustituirse o quedar pendiente según el contexto completo; no la elimines ni reclasifiques automáticamente. Para validar autor, fecha, título o contenido, usa verify_reference_content_APA7/fetch_batch_references.',
        ].join('\n');
    } catch (e) {
        await send({ status: 'thinking' });
        warn(`${call.name} tool failed:`, e);
        return 'No se pudieron verificar los links en este momento.';
    }
}

export async function runReferenceContentTool(
    call: ToolCallLike,
    blocks: any[],
    deps: ReferenceToolDeps,
): Promise<string> {
    const { chain, addStep, send, extractRefUrls, detectClaimMismatch } = deps;
    const citationStyle = normalizeCitationStyle(deps.citationStyle);
    const styleProfile = getCitationStyleProfile(citationStyle);
    await send({ status: 'searching' });
    const query = String(call.args.query && call.args.query !== 'undefined' ? call.args.query : `Verificar correspondencia ${styleProfile.label} y contenido web`).trim();

    const blockIndices = call.name === 'verify_reference_content_APA7' && Array.isArray(call.args.blockIndices)
        ? call.args.blockIndices.map(Number).filter(Number.isFinite)
        : null;
    const hasExplicitUrls = call.name === 'verify_reference_content_APA7'
        && Array.isArray(call.args.urls)
        && call.args.urls.some((url: unknown) => typeof url === 'string' && /^https?:\/\//i.test(url));

    const rawStartIndex = Number(call.args.startIndex ?? call.args.start ?? 0);
    const startIndex = Number.isFinite(rawStartIndex) ? Math.max(0, Math.floor(rawStartIndex)) : 0;
    const rawLimit = Number(call.args.limit ?? 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.floor(rawLimit))) : 10;

    const referenceBlocks = blocks.filter(isReferenceSemanticBlock);
    const totalReferences = referenceBlocks.length;

    if (totalReferences === 0 && !hasExplicitUrls) {
        await send({ status: 'thinking' });
        return 'No se encontraron bloques de referencia explícitamente declarados en el documento actual.';
    }

    let targetBlocks: any[] = [];
    let rangeLabel = '';
    let nextIndex = startIndex;

    if (call.name === 'verify_reference_content_APA7') {
        if (blockIndices && blockIndices.length > 0) {
            targetBlocks = blockIndices.map(index => blocks[index]).filter(isReferenceSemanticBlock);
            rangeLabel = `bloques [${blockIndices.join(', ')}]`;
        } else if (!hasExplicitUrls) {
            nextIndex = Math.min(startIndex + limit, totalReferences);
            targetBlocks = referenceBlocks.slice(startIndex, nextIndex);
            rangeLabel = `indices ${startIndex} a ${nextIndex - 1}`;
        } else {
            targetBlocks = [];
        }
    } else {
        nextIndex = Math.min(startIndex + limit, totalReferences);
        targetBlocks = referenceBlocks.slice(startIndex, nextIndex);
        rangeLabel = `índices ${startIndex} a ${nextIndex - 1}`;
    }

    let urlsToFetch = Array.from(new Set(extractRefUrls(targetBlocks)));
    if (call.name === 'verify_reference_content_APA7' && Array.isArray(call.args.urls)) {
        const explicitUrls = call.args.urls.filter(url => typeof url === 'string' && url.startsWith('http'));
        urlsToFetch = Array.from(new Set([...urlsToFetch, ...explicitUrls]));
        if (!rangeLabel) rangeLabel = 'URLs explícitas proporcionadas';
    }

    info(`[${call.name}] Procesando ${rangeLabel}. URLs encontradas: ${urlsToFetch.join(', ') || 'ninguna'}`);

    if (urlsToFetch.length === 0) {
        await send({ status: 'thinking' });
        if (call.name === 'verify_reference_content_APA7') {
            return `No se encontraron URLs o DOIs verificables en ${rangeLabel || 'el rango solicitado'}. No se validó contenido externo ni metadatos ${styleProfile.label}.`;
        }
        return `Paginación progresada: procesadas referencias de la ${startIndex} a la ${nextIndex - 1} de un total de ${totalReferences}. Estas referencias particulares no contenían URLs válidas.\n\n-> ACUSA ESTA INFORMACIÓN Y CONTINÚA AL SIGUIENTE LOTE EN EL PRÓXIMO TURNO. Nuevo startIndex sugerido para la siguiente iteración: ${nextIndex}.`;
    }

    if (!query) {
        await send({ status: 'thinking' });
        return 'Parámetro query requerido: indicá qué buscar en el contenido de las URLs.';
    }

    if (chain) {
        const hostnames = urlsToFetch.slice(0, 3).map(url => {
            try { return new URL(url).hostname; } catch { return url; }
        });
        const fetchStep = addStep(chain, {
            phase: 'execute',
            label: `Leyendo contenido de ${urlsToFetch.length} URL${urlsToFetch.length > 1 ? 's' : ''}`,
            detail: hostnames.join(', '),
            toolName: 'verify_reference_content_APA7',
            status: 'running',
        });
        await send({ reasoning_step: fetchStep });
    }

    const { fetchUrlText } = await import('@/lib/referenceTools');
    const results = await Promise.allSettled(
        urlsToFetch.map(async (url) => {
            let parsedUrl: URL;
            try { parsedUrl = new URL(url); } catch { return { url, error: 'URL inválida' }; }
            if (!['http:', 'https:'].includes(parsedUrl.protocol)) return { url, error: 'Protocolo no permitido' };
            const hostname = parsedUrl.hostname.toLowerCase();
            if (/^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0)/.test(hostname)) {
                return { url, error: 'Host privado bloqueado' };
            }
            try {
                const fetched = await fetchUrlText(url);
                const passages = extractRelevantPassages(fetched.text, query);
                const result: any = { url, title: fetched.title, passages, resolvedUrl: fetched.resolvedUrl };
                if (fetched.resolvedUrl && fetched.resolvedUrl !== url) {
                    try {
                        const stripWWW = (host: string) => host.replace(/^www\./, '');
                        const originalDomain = stripWWW(parsedUrl.hostname);
                        const resolvedDomain = stripWWW(new URL(fetched.resolvedUrl).hostname);
                        if (originalDomain !== resolvedDomain) {
                            result.domainChanged = true;
                            result.warning = `REDIRECT DETECTADO: ${originalDomain} -> ${resolvedDomain}`;
                        }
                    } catch { /* ignore URL parse failures */ }
                }
                if (fetched.metadata) {
                    result.metadata = fetched.metadata;
                }
                return result;
            } catch (e: any) {
                return { url, error: e?.message ?? 'Error al acceder' };
            }
        }),
    );

    await send({ status: 'thinking' });

    for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        const data = result.value;
        if ('error' in data) continue;
        const pageTitle = data.metadata?.title || data.title;
        if (!pageTitle || pageTitle === data.url) continue;

        let refBlock = targetBlocks.find(block => extractRefUrls([block]).includes(data.url));
        if (!refBlock && targetBlocks.length > 0) {
            refBlock = targetBlocks[0];
        }
        if (refBlock && typeof data.url === 'string') {
            let resolvedDomain = '';
            try { resolvedDomain = new URL(data.resolvedUrl || data.url).hostname; } catch { /* ignore */ }
            data.mismatchWarning = detectClaimMismatch(
                String(refBlock.text || ''),
                pageTitle,
                data.metadata?.siteName,
                resolvedDomain,
            );
        }
    }

    const fulfilledResults = results.map(result => result.status === 'fulfilled' ? result.value : { url: '?', error: String((result as PromiseRejectedResult).reason) });
    const successfulFetches = fulfilledResults.filter(data => !('error' in data)).length;
    const failedFetches = fulfilledResults.length - successfulFetches;
    const warningCount = fulfilledResults.filter((data: any) => !('error' in data) && (data.warning || data.mismatchWarning)).length;

    const lines: string[] = [
        `CONTENIDO DE REFERENCIAS — búsqueda: "${query}"`,
        `URLs consultadas: ${urlsToFetch.length}`,
        `Resultado de lectura: ${successfulFetches} leída${successfulFetches === 1 ? '' : 's'}, ${failedFetches} fallida${failedFetches === 1 ? '' : 's'}, ${warningCount} con advertencia${warningCount === 1 ? '' : 's'}.`,
        `ALCANCE ${styleProfile.label}: esta herramienta aporta evidencia de contenido y metadatos sugeridos. No convierte por sí sola una referencia en correcta; autor, fecha, título y fuente deben coincidir con la referencia antes de corregir.`,
        '',
    ];

    for (const data of fulfilledResults) {
        if ('error' in data) {
            lines.push(`❌ ${data.url}\n   Error: ${data.error}`);
        } else {
            lines.push(`✅ ${data.url}`);
            if (data.resolvedUrl && data.resolvedUrl !== data.url) {
                lines.push(`   🔀 URL resuelta: ${data.resolvedUrl}`);
                if (data.warning) lines.push(`   ⚠️ ${data.warning}`);
            }
            if (data.title && data.title !== data.url) lines.push(`   Título: ${data.title}`);
            if (data.metadata?.author) lines.push(`   Autor sugerido: ${data.metadata.author}`);
            if (data.metadata?.date) lines.push(`   Fecha sugerida: ${data.metadata.date}${data.metadata.dateSource ? ` (${data.metadata.dateSource})` : ''}`);
            if (data.metadata?.modifiedDate) lines.push(`   Última modificación declarada: ${data.metadata.modifiedDate}`);
            if (data.metadata?.siteName) lines.push(`   Sitio: ${data.metadata.siteName}`);
            if (data.mismatchWarning) lines.push(`   🚨 ${data.mismatchWarning}`);
            lines.push(`   Pasajes relevantes:\n${data.passages}`);
        }
        lines.push('');
    }

    const isExplicitUrlOnlyVerification = call.name === 'verify_reference_content_APA7'
        && hasExplicitUrls
        && targetBlocks.length === 0;
    if (isExplicitUrlOnlyVerification) {
        lines.push(`-> ALCANCE DE LA TAREA: verificación puntual de ${urlsToFetch.length} URL${urlsToFetch.length === 1 ? '' : 's'} explícita${urlsToFetch.length === 1 ? '' : 's'} proporcionada${urlsToFetch.length === 1 ? '' : 's'}. No es una revisión completa de la bibliografía.`);
    } else {
        lines.push(`-> PROGRESO DE LA TAREA: procesadas referencias desde la ${startIndex} a la ${nextIndex - 1} de un total de ${totalReferences}.`);
    }
    if (!isExplicitUrlOnlyVerification && nextIndex < totalReferences) {
        lines.push(`-> ACUSA ESTA INFORMACIÓN Y CONTINÚA AL SIGUIENTE LOTE EN EL PRÓXIMO TURNO. Nuevo startIndex sugerido para la siguiente iteración: ${nextIndex}.`);
    } else if (!isExplicitUrlOnlyVerification) {
        if (failedFetches > 0 || warningCount > 0) {
            lines.push(`-> BARRIDO COMPLETADO CON LIMITACIONES: se cubrió el rango disponible, pero ${failedFetches} URL/DOI fallaron y ${warningCount} tuvieron advertencias. No afirmes que todas las referencias son correctas en ${styleProfile.label}; reporta estos pendientes o valida con evidencia adicional.`);
        } else {
            lines.push('-> BARRIDO COMPLETADO: se leyeron las URLs/DOIs disponibles en todas las referencias del rango solicitado. Si ya aplicaste los últimos cambios, pasa a generación libre.');
        }
    }

    return lines.join('\n');
}

export async function runResolveDoiTool(
    call: ToolCallLike,
    disableEnrichment: boolean,
    deps: Pick<ReferenceToolDeps, 'chain' | 'addStep' | 'send' | 'citationStyle'>,
): Promise<string> {
    const { chain, addStep, send } = deps;
    const citationStyle = normalizeCitationStyle(deps.citationStyle);
    if (disableEnrichment) {
        return `No se puede resolver el DOI ${call.args.doi} porque el enriquecimiento bibliográfico externo está deshabilitado por el usuario. El agente debe usar exclusivamente la información presente en el documento o proporcionada en el chat.`;
    }
    try {
        const doi = String(call.args.doi ?? '');
        if (chain && doi) {
            const doiStep = addStep(chain, {
                phase: 'execute',
                label: 'Resolviendo DOI',
                detail: doi,
                toolName: 'resolve_doi',
                status: 'running',
            });
            await send({ reasoning_step: doiStep });
        }
        const resolved = await resolveDoi(doi);
        const apa = resolved.raw ? buildApaFromCrossRef(resolved.raw) : '';
        return [
            `METADATOS DOI ${doi}:`,
            `Título: ${resolved.title}`,
            `Autores: ${resolved.authors || '(sin autor en CrossRef)'}`,
            `Año: ${resolved.year}`,
            `Fuente: ${resolved.source}`,
            `DOI: ${resolved.doi ?? 'N/A'}`,
            `URL: ${resolved.url ?? 'N/A'}`,
            apa ? (citationStyle === 'ieee'
                ? `\nReferencia base generada desde DOI (convierte a IEEE numerado antes de insertar):\n${apa}`
                : `\nReferencia APA 7 generada:\n${apa}`) : '',
        ].filter(Boolean).join('\n');
    } catch (e) {
        warn('resolve_doi tool failed:', e);
        return `No se pudieron obtener los metadatos del DOI ${call.args.doi}.`;
    }
}
