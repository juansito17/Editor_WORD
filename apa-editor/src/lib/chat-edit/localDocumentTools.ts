import { extractBlockTextForSearch } from '@/lib/document-ops/applyOps';
import { describeDocumentPageMetrics, estimateDocumentPageMetrics, resolveDocumentPageGeometry } from '@/lib/documentPageMetrics';
import { resolveDocumentPresentation } from '@/lib/modelPresentation';
import { countWords } from '@/lib/textSegmentation';
import { getDocumentFormatProfile } from '@/lib/documentFormat';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { formatBlockHandle } from '@/lib/blockIds';
import { getToolResultLimit, packJsonItemsWithinBudget } from '@/lib/chat-edit/toolResultGuards';

type ToolCallLike = {
    args: Record<string, unknown>;
};

type SanitizeBlocksForAI = (blocks: any[]) => any[];

function extractDeepBlockText(obj: any, isBlockLevel = true): string {
    if (typeof obj === 'string') return obj;
    if (Array.isArray(obj)) return obj.map(item => extractDeepBlockText(item, isBlockLevel)).join(' ');
    if (obj && typeof obj === 'object') {
        // The block id is an address, not content.
        return Object.entries(obj)
            .filter(([key]) => !(isBlockLevel && key === 'id'))
            .map(([, nested]) => extractDeepBlockText(nested, false))
            .join(' ');
    }
    return '';
}

export function runGrepSearchTool(call: ToolCallLike, blocks: any[]): string {
    const regexStr = String(call.args.regex ?? '');
    if (!regexStr) return 'Error: argumento regex es requerido.';
    const isCaseInsensitive = call.args.case_insensitive !== false;
    const blockType = typeof call.args.type === 'string' ? call.args.type : undefined;

    let regex: RegExp;
    try {
        regex = new RegExp(regexStr, isCaseInsensitive ? 'i' : '');
    } catch (e: any) {
        return `Error de sintaxis Regex: ${e.message}. Por favor intenta con otro patrón cambiando barras invertidas u operadores inseguros.`;
    }

    const hits: string[] = [];
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (blockType && !(blockType === 'Reference'
            ? isReferenceSemanticBlock(b)
            : b.type === blockType)) continue;

        const textToSearch = String(typeof b.text === 'string' ? b.text : extractBlockTextForSearch(b));
        const metadataToSearch = b.metadata ? JSON.stringify(b.metadata) : '';

        const textMatch = regex.test(textToSearch);
        const metaMatch = regex.test(metadataToSearch);

        if (textMatch || metaMatch) {
            const previewParts: string[] = [];
            if (textMatch) {
                previewParts.push(`text: "${textToSearch.slice(0, 200)}${textToSearch.length > 200 ? '...' : ''}"`);
            }
            if (metaMatch) {
                const metaFields: string[] = [];
                if (b.metadata?.note) metaFields.push(`note: "${String(b.metadata.note).slice(0, 200)}"`);
                if (b.metadata?.title) metaFields.push(`title: "${String(b.metadata.title).slice(0, 100)}"`);
                if (!metaFields.length) {
                    metaFields.push(`metadata: ${metadataToSearch.slice(0, 200)}`);
                }
                previewParts.push(metaFields.join(', '));
            }
            const preview = previewParts.join(' | ') || (textToSearch.length > 0 ? textToSearch.slice(0, 150) : metadataToSearch.slice(0, 150));
            const handle = formatBlockHandle(b);
            hits.push(`[Índice: ${i}]${handle ? ` ${handle}` : ''} (${b.type}) -> ${preview}`);

            if (hits.length >= 50) {
                hits.push('...[Límite de 50 coincidencias alcanzado, refina tu regex si no encuentras lo que buscas]...');
                break;
            }
        }
    }

    if (hits.length === 0) {
        return `No se encontraron coincidencias para la expresión regular "${regexStr}".`;
    }
    return `RESULTADOS DE GREP_SEARCH (${hits.length} bloques):\n${hits.join('\n')}\n\n-> INSTRUCCIÓN: Para editar un bloque usa su id (#...) en las operaciones ("id"/"afterId"), que no cambia aunque se inserten o borren bloques. Si usas patch_text o replace_text, copia LITERALMENTE el texto mostrado arriba como "search". Si el texto mostrado esta truncado (termina en "...") o necesitas el JSON completo del bloque, USA read_blocks con ese indice ANTES de generar operaciones. NUNCA construyas el search de memoria.`;
}

export function runSearchDocumentTool(
    call: ToolCallLike,
    blocks: any[],
    sanitizeBlockSrcsForAI: SanitizeBlocksForAI,
): string {
    const query = String(call.args.query ?? '').toLowerCase().trim();
    const typeFilter = call.args.type ? String(call.args.type).trim() : null;
    const defaultRadius = !query && typeFilter === 'Reference' ? 0 : 2;
    const radius = Math.min(5, Math.max(0, Number(call.args.context_radius ?? defaultRadius)));
    const fullJson = Boolean(call.args.full_json ?? false);
    if (!query && !typeFilter) return 'Parámetros insuficientes: proporciona query o type.';
    if (!Array.isArray(blocks) || blocks.length === 0) return 'El documento no tiene bloques.';

    const matchIndices: number[] = [];
    blocks.forEach((b: any, i: number) => {
        const matchesType = !typeFilter || (typeFilter === 'Reference'
            ? isReferenceSemanticBlock(b)
            : b.type === typeFilter);
        const matchesQuery = !query || extractDeepBlockText(b).toLowerCase().includes(query);
        if (matchesType && matchesQuery) matchIndices.push(i);
    });

    if (matchIndices.length === 0) {
        return `No se encontraron bloques que coincidan con "${query}"${typeFilter ? ` (tipo: ${typeFilter})` : ''}.`;
    }

    const toShow = new Set<number>();
    matchIndices.forEach(idx => {
        for (let i = Math.max(0, idx - radius); i <= Math.min(blocks.length - 1, idx + radius); i++) {
            toShow.add(i);
        }
    });
    const sortedIndices = Array.from(toShow).sort((a, b) => a - b);

    const lines = sortedIndices.map(i => {
        const b = blocks[i];
        const isMatch = matchIndices.includes(i);
        const marker = isMatch ? '>>>' : '   ';
        const alwaysFullJson = isMatch && (b.type === 'Table' || b.type === 'ListItem');
        if ((fullJson || alwaysFullJson) && isMatch) {
            return `${marker} [${i}] ${JSON.stringify(sanitizeBlockSrcsForAI([{ ...b, _index: i }])[0])}`; // incluye "id"
        }
        const handle = formatBlockHandle(b);
        return `${marker} [${i}]${handle ? ` ${handle}` : ''} ${b.type} | ${String(b.text ?? b?.metadata?.title ?? '').slice(0, 200)}`;
    });

    return `RESULTADOS search_document (${matchIndices.length} coincidencias, ${sortedIndices.length} bloques mostrados con context_radius=${radius}):\n${lines.join('\n')}\n\nCOINCIDENCIAS en índices: [${matchIndices.join(', ')}]`;
}

export function runReadBlocksTool(
    call: ToolCallLike,
    blocks: any[],
    sanitizeBlockSrcsForAI: SanitizeBlocksForAI,
    documentFormat?: unknown,
): string {
    if (!Array.isArray(blocks) || blocks.length === 0) return 'El documento no tiene bloques.';
    const from = Math.max(0, Number(call.args.from ?? 0));
    const maxBlocksPerRead = 30;
    const requestedTo = Number(call.args.to ?? from + 29);
    const to = Math.min(blocks.length - 1, requestedTo, from + maxBlocksPerRead - 1);
    if (from > to) return `Rango inválido: from=${from} > to=${to}.`;

    const slice = sanitizeBlockSrcsForAI(
        blocks.slice(from, to + 1).map((b: any, i: number) => ({ ...b, _index: from + i })),
    );
    const metrics = describeDocumentPageMetrics(blocks, documentFormat);
    const metricsSection = `\n\nMETRICAS DE EXTENSION DEL DOCUMENTO COMPLETO:\n${metrics}`;
    // Reserva espacio para encabezado y avisos; el resto es para bloques completos.
    const jsonBudget = getToolResultLimit('read_blocks') - metricsSection.length - 600;
    const { included, json } = packJsonItemsWithinBudget(slice, jsonBudget);
    const lastIncluded = from + included.length - 1;
    const wantedTo = Math.min(blocks.length - 1, requestedTo);

    let truncationNote = '';
    if (lastIncluded < to) {
        truncationNote = ` ⚠️ TRUNCADO POR TAMAÑO: solo caben completos los bloques ${from}–${lastIncluded}. Llama read_blocks de nuevo con from=${lastIncluded + 1} to=${Math.min(wantedTo, lastIncluded + maxBlocksPerRead)} para continuar.`;
    } else if (requestedTo > to && requestedTo <= blocks.length - 1) {
        truncationNote = ` ⚠️ TRUNCADO: pediste hasta ${requestedTo}, pero el límite es 30 bloques por llamada. Llama read_blocks de nuevo con from=${to + 1} to=${Math.min(requestedTo, to + maxBlocksPerRead)} para continuar.`;
    }
    if (included.length === 1 && json.length > jsonBudget) {
        truncationNote += ' ⚠️ El bloque es demasiado grande y puede llegar recortado; usa search_document o grep_search para localizar el fragmento exacto.';
    }
    return `BLOQUES [${from}–${lastIncluded}] (${included.length} bloques)${truncationNote}:\n${json}${metricsSection}`;
}

export function runGetDocumentStatsTool(blocks: any[], documentFormat?: unknown): string {
    if (!Array.isArray(blocks) || blocks.length === 0) {
        return 'El documento está vacío (sin bloques).';
    }

    const typeCounts = new Map<string, number>();
    let estimatedWords = 0;
    const headings: string[] = [];
    for (const b of blocks) {
        const type = String(b.type ?? 'unknown');
        typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
        const text = String(b.text ?? b?.metadata?.title ?? '');
        if (text) estimatedWords += countWords(text);
        if (['Heading1', 'Heading2', 'Heading3'].includes(type) && text) {
            headings.push(`${type}: ${text.slice(0, 80)}`);
        }
    }

    const referenceCount = blocks.filter(isReferenceSemanticBlock).length;
    const paragraphCount = typeCounts.get('Paragraph') ?? 0;
    const pageMetrics = estimateDocumentPageMetrics(blocks, resolveDocumentPageGeometry(blocks, documentFormat));
    const calibrationLabel = getDocumentFormatProfile(documentFormat).shortLabel;
    const presentation = resolveDocumentPresentation(blocks);
    const declaredLabels = Object.entries(presentation.labels).map(([key, value]) => `${key}="${value}"`).join(', ');
    const typeBreakdown = [...typeCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([type, count]) => `  ${type}: ${count}`)
        .join('\n');

    return [
        'ESTADÍSTICAS DEL DOCUMENTO:',
        `Total de bloques: ${blocks.length}`,
        presentation.locale
            ? `Idioma declarado (documentPresentation.locale): ${presentation.locale}`
            : 'Idioma declarado: ninguno. Escribe en el idioma del contenido existente (o del usuario si el documento está vacío) y declara metadata.documentPresentation.locale (BCP-47) en el TitlePage o el primer bloque.',
        declaredLabels ? `Etiquetas declaradas: ${declaredLabels}` : '',
        `Palabras estimadas: ~${estimatedWords}`,
        `Páginas estimadas en canvas: ~${pageMetrics.estimatedTotalPages}`,
        `Páginas estimadas de cuerpo: ~${pageMetrics.estimatedBodyPages}`,
        `Páginas estimadas en Word por palabras: ~${pageMetrics.estimatedWordPages}`,
        `Calibración ${calibrationLabel}: ~${pageMetrics.bodyTargetWordsPerPage} palabras de cuerpo por página.`,
        `Párrafos: ${paragraphCount}`,
        `Referencias: ${referenceCount}`,
        '',
        `Distribución por tipo:\n${typeBreakdown}`,
        headings.length > 0 ? `\nSecciones (headings):\n${headings.map(h => `  ${h}`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
}
