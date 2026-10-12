/**
 * documentAnalysis.ts — Análisis inteligente del documento con el modelo seleccionado.
 * Construye el prompt, recorta el documento a un tamaño razonable y normaliza
 * la respuesta JSON del LLM en hallazgos accionables.
 */

import type { ReferenceVerificationSummary } from '@/lib/referenceVerification';

export type AnalysisSeverity = 'critical' | 'warning' | 'suggestion';
export type AnalysisCategory = 'citas' | 'referencias' | 'estructura' | 'redaccion' | 'formato' | 'contenido';

export interface AnalysisFinding {
    id: string;
    severity: AnalysisSeverity;
    category: AnalysisCategory;
    title: string;
    detail: string;
    excerpt: string;
    suggestion: string;
    blockIndices: number[];
}

export interface DocumentAnalysis {
    score: number;
    verdict: string;
    summary: string;
    strengths: string[];
    findings: AnalysisFinding[];
    model?: string;
    analyzedAt?: number;
    /** Resultado de la verificación en internet de la lista de referencias, si se hizo. */
    referenceVerification?: ReferenceVerificationSummary & { error?: string };
}

export type FindingState = 'dismissed' | 'sent' | 'commented';

/** Lo que se guarda con la sesión: el último análisis y qué se hizo con cada hallazgo. */
export interface SavedDocumentAnalysis {
    analysis: DocumentAnalysis;
    findingStates: Record<string, FindingState>;
}

export interface AnalysisBlockInput {
    index: number;
    type: string;
    text: string;
    /** Entrada de la lista de referencias: se verifica en internet. */
    isReference?: boolean;
}
export const ANALYSIS_CATEGORIES: AnalysisCategory[] = ['citas', 'referencias', 'estructura', 'redaccion', 'formato', 'contenido'];

const MAX_BLOCK_CHARS = 1200;
const MAX_DOCUMENT_CHARS = 60000;
const MAX_FINDINGS = 30;

export function buildAnalysisDocument(blocks: AnalysisBlockInput[]): string {
    const lines: string[] = [];
    let total = 0;
    for (const block of blocks) {
        const text = block.text.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const clipped = text.length > MAX_BLOCK_CHARS ? `${text.slice(0, MAX_BLOCK_CHARS)}…` : text;
        const line = `[${block.index}] (${block.type}) ${clipped}`;
        if (total + line.length > MAX_DOCUMENT_CHARS) {
            lines.push('[…documento recortado por longitud…]');
            break;
        }
        lines.push(line);
        total += line.length;
    }
    return lines.join('\n');
}

export function buildAnalysisSystemPrompt(styleLabel: string, isSrs: boolean, referencesVerifiedOnline = false): string {
    const docKind = isSrs
        ? `una especificación de requisitos de software (IEEE 830) con citas ${styleLabel}`
        : `un trabajo académico con normas ${styleLabel}`;
    const srsScope = isSrs
        ? `\nEl documento sigue la plantilla IEEE 830: ${styleLabel} solo rige las citas y la lista de referencias. La portada, los títulos, la numeración de secciones y las tablas de la plantilla (control de versiones, requisitos, escenarios, validación) siguen IEEE 830, no ${styleLabel}: no exijas numeración, títulos ni notas de tabla o figura al estilo ${styleLabel} ni cites ${styleLabel} como norma de presentación. Evalúa la presentación frente a IEEE 830 (completitud de secciones, requisitos identificables, verificables y trazables).\n`
        : '';
    return `Eres un revisor académico experto y exigente. Analizas ${docKind} y detectas problemas reales y concretos.
Revisa: citas en el texto y su correspondencia con la lista de referencias, formato de referencias ${styleLabel}, estructura y jerarquía de títulos, coherencia y claridad de la redacción, ortografía y gramática, consistencia de formato (tablas, figuras, listas) y solidez del contenido (afirmaciones sin respaldo, vacíos argumentativos).
${srsScope}
Reglas:
- Cada hallazgo debe referirse a bloques concretos usando los números entre corchetes [n] del documento.
- No inventes problemas; si algo está bien, no lo reportes. Prioriza lo que más impacto tiene.
${referencesVerifiedOnline ? '- La existencia de cada referencia, sus DOI, sus enlaces y sus años se comprueban en internet por separado: no reportes que una obra no existe, que un DOI es inválido, que un enlace está roto ni que el año no es el de la obra publicada. Sí revisa el formato de las referencias y su correspondencia con las citas (incluido que el año de la cita coincida con el de su referencia).\n' : ''}- "excerpt" es una cita literal corta (máx. 160 caracteres) del texto problemático.
- "suggestion" es una instrucción clara y ejecutable para corregirlo, escrita como orden para un editor.
- Máximo ${MAX_FINDINGS} hallazgos. Escribe "verdict", "summary", "strengths", "title", "detail" y "suggestion" en el idioma predominante del documento; "excerpt" es siempre literal. "severity" y "category" usan exactamente uno de los valores indicados, sin traducirlos.
- "score" de 0 a 100 refleja la calidad global frente a las normas.

Responde ÚNICAMENTE con un objeto JSON válido, sin texto adicional, con esta forma:
{
  "score": 78,
  "verdict": "Buen borrador, falta pulir referencias",
  "summary": "2-3 frases con el diagnóstico general.",
  "strengths": ["fortaleza concreta", "..."],
  "findings": [
    {
      "severity": "critical | warning | suggestion",
      "category": "citas | referencias | estructura | redaccion | formato | contenido",
      "title": "Título corto del problema",
      "detail": "Por qué es un problema, en 1-2 frases.",
      "excerpt": "fragmento literal",
      "suggestion": "Instrucción concreta para arreglarlo.",
      "blockIndices": [3]
    }
  ]
}`;
}

export function buildAnalysisUserPrompt(documentText: string): string {
    return `DOCUMENTO (cada línea es un bloque: [índice] (tipo) texto):\n${documentText}\n\nDevuelve el JSON del análisis.`;
}

const asString = (value: unknown, max = 600): string =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

function normalizeSeverity(value: unknown): AnalysisSeverity {
    const v = asString(value).toLowerCase();
    if (v.startsWith('crit') || v === 'error' || v === 'high' || v === 'alta') return 'critical';
    if (v.startsWith('warn') || v === 'medium' || v === 'media' || v === 'advertencia') return 'warning';
    return 'suggestion';
}

function normalizeCategory(value: unknown): AnalysisCategory {
    const v = asString(value).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const match = ANALYSIS_CATEGORIES.find(category => v.startsWith(category.slice(0, 5)));
    if (match) return match;
    if (v.includes('cita')) return 'citas';
    if (v.includes('ref')) return 'referencias';
    if (v.includes('ortograf') || v.includes('gramat') || v.includes('estilo')) return 'redaccion';
    return 'contenido';
}

export function normalizeDocumentAnalysis(raw: unknown, validBlockIndices: Set<number>): DocumentAnalysis {
    const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const rawScore = Number(data.score);
    const score = Number.isFinite(rawScore) ? Math.round(Math.min(100, Math.max(0, rawScore))) : 0;
    const rawFindings = Array.isArray(data.findings) ? data.findings : [];
    const severityRank: Record<AnalysisSeverity, number> = { critical: 0, warning: 1, suggestion: 2 };

    const findings = rawFindings
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item, i): AnalysisFinding => ({
            id: `f${i}-${Math.random().toString(36).slice(2, 8)}`,
            severity: normalizeSeverity(item.severity),
            category: normalizeCategory(item.category),
            title: asString(item.title, 140) || 'Hallazgo',
            detail: asString(item.detail),
            excerpt: asString(item.excerpt, 200).replace(/^[\s"“”'‘’«»]+|[\s"“”'‘’«»]+$/g, ''),
            suggestion: asString(item.suggestion),
            blockIndices: (Array.isArray(item.blockIndices) ? item.blockIndices : [item.blockIndices])
                .map(Number)
                .filter(index => Number.isInteger(index) && validBlockIndices.has(index))
                .slice(0, 6),
        }))
        .filter(finding => finding.title && (finding.detail || finding.suggestion))
        .slice(0, MAX_FINDINGS)
        .sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

    return {
        score,
        verdict: asString(data.verdict, 120),
        summary: asString(data.summary, 800),
        strengths: (Array.isArray(data.strengths) ? data.strengths : [])
            .map(item => asString(item, 200))
            .filter(Boolean)
            .slice(0, 5),
        findings,
    };
}
