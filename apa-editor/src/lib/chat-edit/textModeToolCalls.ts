import { info } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';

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

export function buildTextToolDescriptions(tools: ToolDeclaration[]): string {
    if (!tools.length) return '';
    const lines = tools.map(t => {
        const params = t.parameters?.properties
            ? Object.entries(t.parameters.properties as Record<string, any>)
                .map(([key, schema]: [string, any]) => {
                    const required = Array.isArray(t.parameters?.required) && t.parameters.required.includes(key)
                        ? 'obligatorio' : 'opcional';
                    const type = schema.type ?? 'string';
                    const desc = schema.description ? ` — ${schema.description}` : '';
                    return `  - \`${key}\` (${type}, ${required})${desc}`;
                }).join('\n')
            : '  (sin parámetros)';
        return `### ${t.name}\n${t.description ?? 'Sin descripción'}\n\nParámetros:\n${params}`;
    });
    return [
        '',
        '────────────────────────────────────────────',
        'HERRAMIENTAS DISPONIBLES',
        '────────────────────────────────────────────',
        '',
        'Para llamar una herramienta, responde EXACTAMENTE con este formato:',
        '',
        `${TOOL_CALL_MARKER}{"name":"herramienta","args":{"arg1":"valor1"}}${TOOL_CALL_END}`,
        '',
        'El sistema responderá con el resultado en este formato:',
        '',
        `${TOOL_RESULT_MARKER}`,
        `name: nombre_herramienta`,
        `status: ok | error`,
        `chars: N`,
        `───`,
        `<contenido del resultado>`,
        `───`,
        `${TOOL_RESULT_END}`,
        '',
        '## Cómo elegir las herramientas',
        'Interpreta la intención del usuario y usa solo las herramientas necesarias:',
        '- ¿El usuario pide corregir citas intratextuales? → correct_in_text_citations (la herramienta analiza TODO el documento)',
        '- ¿El usuario pide corregir referencias bibliográficas? → correct_references (la herramienta analiza TODO el documento)',
        '- ¿El texto tiene palabras pegadas ("enel", "dela")? → fix_merged_words (la herramienta analiza TODO el documento)',
        '- ¿Necesitas información actualizada sobre normas APA? → web_search',
        '- ¿Necesitas leer/verificar el contenido externo real de una referencia concreta? → verify_reference_content_APA7',
        '- ¿Necesitas revisar por lotes el contenido externo real de muchas referencias? → fetch_batch_references',
        '- ¿El usuario dijo "cada referencia", "todas las referencias" o "busca en internet cada referencia"? → usa fetch_batch_references por lotes o verify_reference_content_APA7 sobre todos los blockIndices; si no cubres todo, declara cobertura parcial.',
        '- ¿El usuario pide ubicar citas de referencias en el cuerpo? → identifica autor/año y busca cada patrón con grep_search o search_document antes del informe final.',
        '- ¿El usuario pide cambiar fuentes por otras en español y actualizar citas? → busca pocas candidatas por fuente, selecciona las mejores y usa edit_document; no repitas web_search indefinidamente.',
        '- ¿Necesitas leer el contenido real de un bloque? → read_blocks',
        '- ¿Necesitas encontrar un patrón específico? → grep_search o search_document',
        '- ¿Necesitas aplicar un cambio puntual en texto EXACTO que ya leíste? → edit_document (el oldText debe ser LITERAL del documento)',
        '- ¿Necesitas ordenar alfabéticamente la bibliografía/referencias? → edit_document con una sola op: {"op":"sort_references"}. No borres ni reconstruyas referencias.',
        '- ¿Necesitas mover, borrar o insertar una sección completa? → edit_document con move_section/delete_section/insert_before_section/insert_after_section usando el texto exacto del heading.',
        '- ¿Necesitas solo eliminar espacios tras coma decimal en cifras? → usa edit_document con op:"normalize_decimal_commas" e indices opcionales; NO uses patch_text literal para ese caso.',
        'No uses herramientas que no sean necesarias para la tarea del usuario.',
        '',
        'IMPORTANTE: correct_in_text_citations, correct_references y fix_merged_words analizan el documento ESTRUCTURALMENTE. Úsalas para correcciones masivas. NO uses edit_document con patch_text para corregir citas o referencias — el patch_text requiere una frase LITERAL exacta del documento y fallará si no coincide carácter por carácter.',
        '',
        '## Reglas',
        '1. **Lee antes de editar**: No edites un bloque sin haber leído su contenido real.',
        '2. **Una herramienta por marcador**: Cada <|tool_call|> debe contener una sola herramienta.',
        '3. **Sin texto alrededor**: Cuando llames herramientas, solo los marcadores, sin texto adicional.',
        '4. **Paraleliza**: Encadena varios <|tool_call|> consecutivos para herramientas independientes.',
        '5. **Itera si es necesario**: Si un resultado no es lo que esperabas, refina y vuelve a intentar.',
        '6. **No inventes**: Si un tool_result tiene error, no improvises. Reporta el error o reintenta.',
        '7. **Genera al final**: Solo escribe ---JSON--- y ---EXPLICACIÓN--- cuando hayas terminado.',
        '8. **No uses tablas con pipes (|)**: Para datos tabulares usa listas con **negritas**.',
        '9. **Correcciones masivas → herramienta especializada**: Para citas, referencias o palabras pegadas, USA las herramientas que analizan todo el documento. No generes ops manuales con patch_text para estos casos.',
        '10. **Honestidad de evidencia**: search_document, grep_search y read_blocks solo leen el documento cargado. No afirmes que leíste internet, PDFs, metadatos remotos ni el contenido real de fuentes externas salvo que hayas usado verify_reference_content_APA7, fetch_batch_references, web_fetch o web_search con resultados suficientes.',
        '11. **Idiomas en fuentes externas**: Si el usuario pregunta por chino, ruso, cirílico, hanzi u otro idioma dentro de las fuentes originales, debes usar verify_reference_content_APA7 o fetch_batch_references. Si solo revisaste la bibliografía visible, dilo como limitación.',
        '12. **Cobertura total**: Si el usuario pidió revisar cada/todas las referencias, no presentes una verificación como total si solo verificaste candidatas. Indica el alcance exacto o sigue usando lotes hasta cubrirlas.',
        '13. **Reporte granular**: Para referencias extranjeras citadas, cada referencia debe incluir referencia completa, idioma, verificación externa, y cada cita con índice de bloque y fragmento literal. Prohibido cerrar solo con conteos o resumen narrativo.',
        '14. **Reemplazo de fuentes**: Tras 1-2 búsquedas razonables por fuente, deja de investigar y aplica edit_document con las sustituciones seguras. Si no hay reemplazo suficiente, deja pendiente explícito. No agotes el bucle buscando equivalentes perfectos.',
        '15. **Salida limpia**: No incluyas frases de proceso, promesas de acciones futuras ni menciones de rondas o herramientas en el informe final.',
        '',
        '────────────────────────────────────────────',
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
