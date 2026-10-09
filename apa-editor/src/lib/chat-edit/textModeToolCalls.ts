import { info } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';

export const TOOL_CALL_OPEN_VARIANTS = ['<|tool_call|>', '<|tool_call>'];
export const TOOL_CALL_CLOSE_VARIANTS = ['<|/tool_call|>', '</|tool_call|>', '<|/tool_call>', '</|tool_call>'];
export const TOOL_RESULT_OPEN_VARIANTS = ['<|tool_result|>', '<|tool_result>'];
export const TOOL_RESULT_CLOSE_VARIANTS = ['<|/tool_result|>', '</|tool_result|>', '<|/tool_result>', '</|tool_result>'];

// Canonical markers (used for constructing messages, not parsing)
export const TOOL_CALL_MARKER = '<|tool_call|>';
export const TOOL_CALL_END = '<|/tool_call|>';
export const TOOL_RESULT_MARKER = '<|tool_result|>';
export const TOOL_RESULT_END = '<|/tool_result|>';

/** Find the earliest occurrence of any marker variant. */
export function findEarliest(buffer: string, variants: string[], searchFrom: number): { index: number; len: number } | null {
    let bestIdx = -1;
    let bestLen = 0;
    for (const variant of variants) {
        const idx = buffer.indexOf(variant, searchFrom);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx || (idx === bestIdx && variant.length > bestLen))) {
            bestIdx = idx;
            bestLen = variant.length;
        }
    }
    return bestIdx === -1 ? null : { index: bestIdx, len: bestLen };
}

export function buildTextToolDescriptions(tools: ToolDeclaration[], citationStyle: CitationStyle = 'apa7'): string {
    if (!tools.length) return '';
    const style = normalizeCitationStyle(citationStyle);
    const styleProfile = getCitationStyleProfile(style);
    const citationRule = style === 'ieee'
        ? 'En IEEE, usa citas numericas [n] y referencias numeradas; la etiqueta bibliográfica literal se declara con type:"ReferenceHeading" o metadata.role:"reference-heading".'
        : 'En APA 7, usa citas autor-fecha y declara la etiqueta bibliográfica literal con type:"ReferenceHeading" o metadata.role:"reference-heading".';
    const citationLookupRule = style === 'ieee'
        ? '- Si el usuario pide ubicar citas de referencias en el cuerpo, identifica el numero IEEE [n] y verifica los bloques relacionados con search_document/read_blocks antes del informe final.'
        : '- Si el usuario pide ubicar citas de referencias en el cuerpo, identifica autor/ano y verifica los bloques relacionados con search_document/read_blocks antes del informe final.';
    const sortReferenceRule = style === 'ieee'
        ? '- Si decides reordenar referencias IEEE, calcula el orden por primera aparicion y declaralo completo: {"op":"sort_references","sourceIds":["id-primero","id-segundo"]}. El runtime solo aplica esa secuencia; no la calcula ni la completa.'
        : '- Si decides reordenar referencias APA 7, declara el orden completo que elegiste: {"op":"sort_references","sourceIds":["id-primero","id-segundo"]}. Si faltan sourceIds, usa "indices" con todos los indices de referencias. El runtime no ordena ni completa la secuencia.';
    const lines = tools.map(t => {
        const params = t.parameters?.properties
            ? Object.entries(t.parameters.properties as Record<string, any>)
                .map(([key, schema]: [string, any]) => {
                    const required = Array.isArray(t.parameters?.required) && t.parameters.required.includes(key)
                        ? 'obligatorio' : 'opcional';
                    const type = schema.type ?? 'string';
                    const desc = schema.description ? ` - ${schema.description}` : '';
                    return `  - \`${key}\` (${type}, ${required})${desc}`;
                }).join('\n')
            : '  (sin parametros)';
        return `### ${t.name}\n${t.description ?? 'Sin descripcion'}\n\nParametros:\n${params}`;
    });
    return [
        '',
        '--------------------------------------------',
        'HERRAMIENTAS DISPONIBLES',
        '--------------------------------------------',
        '',
        'Para llamar una herramienta, responde EXACTAMENTE con este formato:',
        '',
        `${TOOL_CALL_MARKER}{"name":"herramienta","args":{"arg1":"valor1"}}${TOOL_CALL_END}`,
        '',
        'El sistema respondera con el resultado en este formato:',
        '',
        `${TOOL_RESULT_MARKER}`,
        'name: nombre_herramienta',
        'status: ok | error',
        'chars: N',
        '---',
        '<contenido del resultado>',
        '---',
        `${TOOL_RESULT_END}`,
        '',
        '## Como elegir las herramientas',
        `Estilo bibliografico activo: ${styleProfile.label}. ${citationRule}`,
        'Interpreta la intencion del usuario y usa solo las herramientas necesarias:',
        '- Si el usuario pide corregir citas intratextuales, usa correct_in_text_citations.',
        '- Si el usuario pide corregir referencias bibliograficas existentes, usa correct_references.',
        ...(tools.some(tool => tool.name === 'fix_merged_words') ? ['- Si el texto tiene palabras pegadas, usa fix_merged_words.'] : []),
        `- Si necesitas informacion actualizada sobre ${styleProfile.label} o evidencia externa, usa web_search.`,
        '- Si necesitas leer/verificar el contenido externo real de una referencia concreta, usa verify_reference_content_APA7.',
        '- Si necesitas revisar por lotes el contenido externo real de muchas referencias, usa fetch_batch_references.',
        '- Si el usuario pidio revisar cada/todas las referencias, usa lotes o blockIndices hasta cubrirlas; si no cubres todo, declara cobertura parcial.',
        citationLookupRule,
        '- Si el usuario pide cambiar fuentes por otras y actualizar citas, busca pocas candidatas por fuente, selecciona las mejores y usa edit_document; no repitas web_search indefinidamente.',
        '- Si necesitas leer el contenido real de un bloque, usa read_blocks.',
        '- Si necesitas encontrar contenido local, usa search_document; usa grep_search solo cuando de verdad necesitas un patron exacto.',
        '- Si necesitas aplicar un cambio puntual en texto exacto ya leido, usa edit_document.',
        sortReferenceRule,
        '- Si necesitas mover, borrar o insertar una seccion completa, usa edit_document con las operaciones estructurales.',
        '- Si necesitas normalizar cifras con coma decimal, usa edit_document con op:"normalize_decimal_commas".',
        'No uses herramientas que no sean necesarias para la tarea del usuario.',
        '',
        'IMPORTANTE: correct_in_text_citations y correct_references analizan el documento estructuralmente. Usalas para correcciones masivas. No uses patch_text para corregir citas o referencias si existe una herramienta especializada.',
        '',
        '## Reglas',
        '1. Lee antes de editar: no edites un bloque sin haber leido su contenido real.',
        '2. Una herramienta por marcador: cada llamada debe contener una sola herramienta.',
        '3. Sin texto alrededor: cuando llames herramientas, solo los marcadores.',
        '4. Paraleliza herramientas independientes cuando sea posible.',
        '5. Itera si es necesario.',
        '6. No inventes resultados si una herramienta falla.',
        '7. Genera ---JSON--- y ---EXPLICACION--- solo al final.',
        '8. Para datos tabulares en el informe final, usa listas si no necesitas una tabla real.',
        '9. Para citas, referencias o palabras pegadas, prefiere herramientas especializadas.',
        '10. search_document, grep_search y read_blocks solo leen el documento cargado. No afirmes lectura externa salvo que uses herramientas externas.',
        '11. Si el usuario pregunta por idiomas o contenido dentro de fuentes originales, usa verify_reference_content_APA7 o fetch_batch_references.',
        '12. Si el usuario pidio cobertura total de referencias, declara alcance exacto o sigue por lotes hasta cubrirlas.',
        '13. Para referencias extranjeras citadas, incluye referencia completa, idioma, verificacion externa y cada cita con indice de bloque y fragmento literal.',
        '14. Tras pocas busquedas razonables por fuente, aplica sustituciones seguras o deja pendientes explicitos.',
        '15. Salida limpia: no incluyas frases de proceso, rondas ni nombres de herramientas en el informe final.',
        '',
        '--------------------------------------------',
        ...lines,
        '',
    ].join('\n');
}
/**
 * Escanea el buffer de texto en busca de marcadores <|tool_call|> completos
 * usando indexOf (robusto, sin regex para evitar edge cases de encoding).
 * Retorna los tool calls parseados y el buffer restante (sin procesar).
 * Los marcadores parciales se mantienen en el buffer restante.
 */
export function parseTextToolCalls(buffer: string): { calls: ToolCall[]; remaining: string } {
    const calls: ToolCall[] = [];
    let searchFrom = 0;
    const allMarkerRanges: Array<{ start: number; end: number }> = [];

    while (true) {
        // Find the next opening marker (any variant)
        const openMatch = findEarliest(buffer, TOOL_CALL_OPEN_VARIANTS, searchFrom);
        if (!openMatch) break;
        const start = openMatch.index;
        const jsonStart = start + openMatch.len;

        // Find the CLOSEST closing marker after the opening (any variant)
        const closeMatch = findEarliest(buffer, TOOL_CALL_CLOSE_VARIANTS, jsonStart);
        if (!closeMatch) break; // Unclosed marker — stop

        const markerEnd = closeMatch.index + closeMatch.len;

        // Record marker range (even unparseable ones get stripped from remaining)
        allMarkerRanges.push({ start, end: markerEnd });

        // Extract JSON between opening and closing markers
        const rawContent = buffer.slice(jsonStart, closeMatch.index).trim();
        const braceStart = rawContent.indexOf('{');
        const braceEnd = rawContent.lastIndexOf('}');
        if (braceStart !== -1 && braceEnd !== -1 && braceEnd > braceStart) {
            const jsonStr = rawContent.slice(braceStart, braceEnd + 1);
            let parsed: any;
            try { parsed = JSON.parse(jsonStr); } catch {
                try { parsed = JSON.parse(jsonrepair(jsonStr)); } catch {
                    info(`[single-loop] parseTextToolCalls: skipping unparseable JSON: ${jsonStr.slice(0, 120)}`);
                }
            }
            if (parsed && typeof parsed.name === 'string') {
                calls.push({
                    name: parsed.name,
                    args: (parsed.args ?? parsed.arguments ?? {}) as Record<string, unknown>,
                });
            }
        }

        searchFrom = markerEnd;
    }

    // Strip ALL matched marker ranges from remaining text
    let remaining = buffer;
    if (allMarkerRanges.length > 0) {
        const parts: string[] = [];
        let cursor = 0;
        for (const range of allMarkerRanges) {
            if (range.start > cursor) parts.push(buffer.slice(cursor, range.start));
            cursor = range.end;
        }
        if (cursor < buffer.length) parts.push(buffer.slice(cursor));
        remaining = parts.join('');
    }

    return { calls, remaining };
}

// ── Main loop ──────────────────────────────────────────────────────────────────

/**
 * Elimina TODOS los marcadores <|tool_call|>...</|tool_call|> y
 * <|tool_result|>...</|tool_result|> del texto usando indexOf.
 * Mucho más robusto que regex porque no sufre backtracking catastrófico
 * ni falla con caracteres invisibles o encoding raro del LLM.
 */
export function stripAllToolMarkers(text: string): string {
    let result = text;

    // Strip <|tool_call|>...<|/tool_call|> blocks (all variants)
    while (true) {
        const openMatch = findEarliest(result, TOOL_CALL_OPEN_VARIANTS, 0);
        if (!openMatch) break;
        const start = openMatch.index;
        const closeMatch = findEarliest(result, TOOL_CALL_CLOSE_VARIANTS, start + openMatch.len);
        if (!closeMatch) {
            result = result.slice(0, start);
            break;
        }
        result = result.slice(0, start) + result.slice(closeMatch.index + closeMatch.len);
    }

    // Strip <|tool_result|>...<|/tool_result|> blocks (all variants)
    while (true) {
        const openMatch = findEarliest(result, TOOL_RESULT_OPEN_VARIANTS, 0);
        if (!openMatch) break;
        const start = openMatch.index;
        const closeMatch = findEarliest(result, TOOL_RESULT_CLOSE_VARIANTS, start + openMatch.len);
        if (!closeMatch) {
            result = result.slice(0, start);
            break;
        }
        result = result.slice(0, start) + result.slice(closeMatch.index + closeMatch.len);
    }

    // Strip wrapper tags like <|tool_calls|> or <|/tool_calls|>
    result = result.replace(/<\|[\\]?\/?tool_calls\|?>/g, '');

    return result;
}
