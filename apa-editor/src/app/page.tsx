"use client";

/** Infiere la categoría semántica de una entrada de memoria (retrocompatibilidad con entries sin category). */
function inferMemoryCategory(key: string, value: string): string {
    const k = key.toLowerCase();
    const v = value.toLowerCase();
    if (/institución|universidad|facultad|carrera|curso|docente|instructor|sede/.test(k + v)) return 'project_fact';
    if (/cita|referencia|apa|bibliograf|formato/.test(k + v)) return 'reference_style';
    if (/no |evita|siempre|nunca|prefiero|prefer/.test(k + v)) return 'feedback';
    return 'preference';
}

// generateId() requires a secure context (HTTPS/localhost).
// This fallback works on plain HTTP (e.g. local network access via IP).
function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
import React, { useRef, useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FileText, Download, CheckCircle, Loader2, Upload, MessageSquare, Send, X, User, Bot, History, PlusCircle, Trash2, FilePlus, ChevronDown, Paperclip, Settings, Square, Undo2, Redo2, ImagePlus, Plus, Star } from 'lucide-react';
import { motion } from 'framer-motion';
import { CommentCard } from './CommentSidebar';
import { getReferenceCanvasWarnings } from '@/lib/referenceReview';
import { DEFAULT_GITHUB_COPILOT_MODEL, GITHUB_COPILOT_MODEL_OPTIONS, type GitHubCopilotModelId } from '@/lib/githubCopilotModels';
import { CLAUDE_CODE_MODEL_OPTIONS, DEFAULT_CLAUDE_CODE_MODEL, type ClaudeCodeModelId } from '@/lib/claudeCodeModels';

type GeminiRestModelId = 'gemini-3-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-pro' | 'gemini-3-pro-preview' | 'gemini-3.1-pro-preview' | 'gemini-3.1-flash-lite-preview' | 'gemini-2.5-flash' | 'gemma-4-31b-it';
type WebSearchModelId = 'gemini-3-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-3.1-flash-lite-preview' | 'gemini-2.5-flash' | 'gemini-3.1-pro-preview';
type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

const GEMINI_REST_MODEL_OPTIONS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
  'gemma-4-31b-it',
];

const GEMINI_CLI_MODEL_OPTIONS: GeminiRestModelId[] = GEMINI_REST_MODEL_OPTIONS.filter(
  model => model !== 'gemma-4-31b-it',
);

const DEFAULT_GEMINI_CLI_FALLBACK_MODELS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
];

const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
  'gemma-4-31b-it',
];

const WEB_SEARCH_MODEL_OPTIONS: WebSearchModelId[] = [
  'gemini-3-flash-preview',
  'gemini-3.1-pro-preview',
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-2.5-flash',
];

const DEFAULT_WEB_SEARCH_PRIMARY_MODEL: WebSearchModelId = 'gemini-2.5-flash';
const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = 'medium';

interface Comment {
  id: string;
  text: string;
  blockIndices: number[];
  selection: string;
  status: 'pending' | 'completed';
  author?: string;
  date?: string;
}

function splitPipeCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return [];
  const normalized = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return normalized.split('|').map(cell => cell.trim()).filter(Boolean);
}

function isMarkdownSeparatorCell(cell: string): boolean {
  const trimmed = cell.trim();
  if (!trimmed) return false;
  const withoutColons = trimmed.replace(/:/g, '');
  return withoutColons.length >= 3 && [...withoutColons].every(ch => ch === '-');
}

function parsePipeTableRows(text: string): string[][] | null {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && line.includes('|'));

  if (lines.length >= 2) {
    const header = splitPipeCells(lines[0]);
    const separatorIndex = lines.findIndex((line, index) => {
      if (index === 0) return false;
      const cells = splitPipeCells(line);
      if (cells.length === 0) return false;
      return cells.every(isMarkdownSeparatorCell);
    });

    if (header.length >= 2 && separatorIndex > 0) {
      const rows = lines
        .slice(separatorIndex + 1)
        .map(splitPipeCells)
        .filter(row => row.length >= header.length)
        .map(row => row.slice(0, header.length));

      if (rows.length > 0) {
        return [header, ...rows];
      }
    }
  }

  // Fallback for compact one-line tables where separator and rows were collapsed.
  const compactTokens = text.split('|').map(token => token.trim()).filter(Boolean);
  const firstSeparatorIndex = compactTokens.findIndex(isMarkdownSeparatorCell);
  if (firstSeparatorIndex <= 1) return null;

  const header = compactTokens.slice(0, firstSeparatorIndex);
  let cursor = firstSeparatorIndex;
  while (cursor < compactTokens.length && isMarkdownSeparatorCell(compactTokens[cursor])) cursor++;

  const dataTokens = compactTokens.slice(cursor);
  if (header.length < 2 || dataTokens.length < header.length) return null;

  const rows: string[][] = [header];
  for (let i = 0; i + header.length <= dataTokens.length; i += header.length) {
    rows.push(dataTokens.slice(i, i + header.length));
  }

  return rows.length > 1 ? rows : null;
}

function isWebSearchCompatibleModel(model: GeminiRestModelId): model is WebSearchModelId {
  return model === 'gemini-3-flash-preview' || model === 'gemini-2.5-flash-lite' || model === 'gemini-3.1-flash-lite-preview' || model === 'gemini-2.5-flash' || model === 'gemini-3.1-pro-preview';
}

interface ReasoningStep {
  phase: 'plan' | 'skill_route' | 'execute' | 'verify' | 'reflect';
  stepIndex: number;
  label: string;
  detail: string;
  status?: 'pending' | 'running' | 'completed' | 'failed';
  confidence?: number;
  toolName?: string;
  outcome?: 'ok' | 'partial' | 'skipped' | 'failed';
}

interface TaskPlan {
  taskType: string;
  steps: string[];
  estimatedLoops: number;
  selectedSkills: string[];
}

interface VerificationCheck {
  name: string;
  result: 'ok' | 'warning' | 'fail';
  detail: string;
}

interface VerificationResult {
  passed: boolean;
  checks: VerificationCheck[];
  corrections: string[];
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string[];
  /** Pensamiento en streaming — texto acumulándose en tiempo real antes de completarse */
  thinkingStream?: string;
  selectionPreview?: string;
  images?: { name: string; data: string; mimeType: string }[];
  reasoningSteps?: ReasoningStep[];
  taskPlan?: TaskPlan;
  verificationResult?: VerificationResult;
  checkpoint?: { id: string; label: string };
}

type DisplayStepState = 'running' | 'pending' | 'completed' | 'failed';

function getDisplayStepState(step: ReasoningStep, msgFinished: boolean): DisplayStepState {
  if (msgFinished) return step.outcome === 'failed' ? 'failed' : 'completed';
  if (step.outcome === 'failed' || step.status === 'failed') return 'failed';
  if (step.status === 'completed') return 'completed';
  if (step.status === 'running') return 'running';
  return 'pending';
}

function getProcessSummary(steps: ReasoningStep[], msgFinished: boolean, taskPlan?: TaskPlan) {
  const counts = { running: 0, pending: 0, completed: 0, failed: 0 };
  for (const step of steps) {
    counts[getDisplayStepState(step, msgFinished)] += 1;
  }

  const activeStep = !msgFinished ? steps.find(step => getDisplayStepState(step, false) === 'running') : undefined;
  const queuedCount = counts.pending;
  const totalCount = steps.length;
  const completedCount = counts.completed + counts.failed;
  const planCount = taskPlan?.steps?.length ?? 0;

  const headerLabel = activeStep
    ? activeStep.label
    : queuedCount > 0
      ? `Preparando ${queuedCount} paso${queuedCount !== 1 ? 's' : ''}`
      : totalCount > 0
        ? `${completedCount} de ${totalCount} pasos completados`
        : planCount > 0
          ? `Plan previsto: ${planCount} paso${planCount !== 1 ? 's' : ''}`
          : 'Ver proceso';

  return {
    counts,
    activeStep,
    headerLabel,
    totalCount,
    completedCount,
  };
}

interface Checkpoint {
  id: string;
  label: string;
  createdAt: number;
  blocks: any[];
  comments: Comment[];
  chatThread: ChatMessage[];
  canvasHistory: CanvasRevision[];
  canvasHistoryIndex: number;
}

interface ChatSession {
  id: string;
  title: string;
  docTitle: string;
  createdAt: number;
  lastMessageAt?: number;
  messageCount?: number;
  blocks: any[];
  chatThread: ChatMessage[];
  canvasHistory?: CanvasRevision[];
  canvasHistoryIndex?: number;
  comments?: Comment[];
  checkpoints?: Checkpoint[];
  rawContent?: string;
  favorite?: boolean;
  claudeCodeSessionId?: string;
}

interface CanvasRevision {
  blocks: any[];
  comments: Comment[];
  source: 'import' | 'auto-structure' | 'chat';
  summary: string;
  createdAt: number;
}

// ── Paginación estilo Word ────────────────────────────────────────────────────
// Hoja carta a 96 dpi: 816×1056px; márgenes 1in (96px) en todos los lados
// Área de contenido: 624×864px
const PAGE_CONTENT_HEIGHT = 864;
const PAGE_CONTENT_WIDTH = 624; // 8.5in - 2×1in = 6.5in × 96dpi

function estimateBlockHeight(block: any): number {
  // 12pt a 96dpi = 16px; interlineado doble = 32px por línea
  const lineH = 32;
  // Área de contenido: 816px - 2×96px márgenes = 624px ÷ ~8px por carácter (TNR 12pt)
  const cpl = 78;
  switch (block.type) {
    case 'PageBreak':
    case 'TableOfContents': // ocupa su propia página
    case 'TableOfFigures': // ocupa su propia página
    case 'TitlePage': return PAGE_CONTENT_HEIGHT; // ocupa la hoja completa → siguiente bloque en página nueva
    case 'Title':
    case 'Heading1': return lineH;
    case 'Heading2': return lineH;
    case 'Abstract':
    case 'Heading4':
    case 'Heading5': {
      // Heading4/5 contienen el texto del párrafo inline — calcular como párrafo normal
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
    case 'ListItem': {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / (cpl - 4)));
      return lines * lineH;
    }
    case 'Reference': {
      // References tend to be short paragraphs; cap estimation to avoid heading orphaning.
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return Math.min(lines, 6) * lineH;
    }
    case 'Table': {
      // Las celdas de tabla usan lineHeight 1.2 (no doble espacio).
      // ~19px por línea de celda. Estimamos 1 línea por celda promedio.
      const tableLineH = 19;
      const rows = parsePipeTableRows(String(block.text ?? '')) || [['', '']];
      // +2: "Tabla N" heading + title italic (usando lineH del doc)
      return (rows.length * tableLineH) + (2 * lineH) + 16; // +16px nota
    }
    default: {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
  }
}

function _paginateBlocks(blocks: any[]): any[][] {
  const pages: any[][] = [[]];
  let currentH = 0;
  let referencesSectionStarted = false;

  const isHeadingBlock = (block: any): boolean =>
    ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(block?.type);

  const isListItemBlock = (block: any): boolean => block?.type === 'ListItem';

  const findNextNonEmptyBlock = (fromIndex: number): any | null => {
    for (let j = fromIndex + 1; j < blocks.length; j++) {
      const candidate = blocks[j];
      const isEmptyParagraph = candidate?.type === 'Paragraph' && String(candidate?.text ?? '').trim().length === 0;
      if (isEmptyParagraph) continue;
      return candidate;
    }
    return null;
  };

  const isReferencesHeading = (block: any, index: number): boolean => {
    if (!block || typeof block !== 'object') return false;
    if (!isHeadingBlock(block)) return false;

    // Deteccion estructural sin regex: si el siguiente bloque no vacio es Reference,
    // tratamos este heading como inicio de la seccion de referencias.
    const nextNonEmpty = findNextNonEmptyBlock(index);
    return nextNonEmpty?.type === 'Reference';
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];

    if (block?.type === 'PageBreak') {
      const currentPage = pages[pages.length - 1];
      const hasMeaningfulContent = currentPage.some(b =>
        b.type !== 'PageBreak' &&
        !(b.type === 'Paragraph' && !b.text?.trim())
      );
      if (hasMeaningfulContent) {
        pages.push([]);
        currentH = 0;
      }
      pages[pages.length - 1].push(block);
      continue;
    }

    // APA 7: Tabla de contenido ocupa su propia página
    if (block?.type === 'TableOfContents') {
      const currentPage = pages[pages.length - 1];
      const hasMeaningfulContent = currentPage.some(b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()));
      if (hasMeaningfulContent) { pages.push([]); currentH = 0; }
      pages[pages.length - 1].push(block);
      pages.push([]);
      currentH = 0;
      continue;
    }

    // APA 7: la sección de referencias debe iniciar en una hoja nueva.
    const startsReferencesSection = !referencesSectionStarted && (isReferencesHeading(block, i) || block?.type === 'Reference');
    if (startsReferencesSection) {
      referencesSectionStarted = true;
      const currentPage = pages[pages.length - 1];
      const hasMeaningfulContent = currentPage.some(b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()));
      if (hasMeaningfulContent) {
        pages.push([]);
        currentH = 0;
      }
    }

    const h = estimateBlockHeight(block);
    const nextBlock = blocks[i + 1];
    const nextH = nextBlock ? estimateBlockHeight(nextBlock) : 0;
    const isHeading = isHeadingBlock(block);
    const isListItem = isListItemBlock(block);

    // Protección viuda/huérfano:
    // - Encabezados: reservar también el siguiente bloque.
    // - Viñetas consecutivas: reservar también el siguiente item para evitar cortes visuales feos.
    const needsCompanionBlock = (isHeading || isListItem) && Boolean(nextBlock) &&
      (isHeading || isListItemBlock(nextBlock));
    const needed = h + (needsCompanionBlock ? nextH : 0);

    if (currentH + needed > PAGE_CONTENT_HEIGHT && pages[pages.length - 1].length > 0) {
      pages.push([]);
      currentH = 0;
    }
    pages[pages.length - 1].push(block);
    currentH += h;
  }
  return pages;
}

// ── Paginación con alturas reales (DOM measurement) ───────────────────────────
// Reemplaza paginateBlocks cuando se dispone de alturas medidas en el navegador.
// Si una altura medida es 0 o falta, cae en estimateBlockHeight como respaldo.
// Los bloques divisibles (Paragraph, BlockQuote, Abstract, Reference) se parten
// en límite de palabra cuando no caben completos, igual que hace Word.
function paginateBlocksWithHeights(blocks: any[], measuredHeights: number[]): any[][] {
  const lineH = 32; // 12pt × doble espacio × 96dpi/72 ≈ 32px
  const cpl = 76;   // caracteres por línea estimados (TNR 12pt, 6.5in)

  const pages: any[][] = [[]];
  let currentH = 0;
  let referencesSectionStarted = false;

  const isHeadingBlock = (b: any): boolean =>
    ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(b?.type);
  const isListItemBlock = (b: any): boolean => b?.type === 'ListItem';
  const isSplittable = (b: any): boolean =>
    ['Paragraph', 'BlockQuote', 'Abstract', 'Reference', 'Table'].includes(b?.type);

  const findNextNonEmptyBlock = (fromIndex: number): any | null => {
    for (let j = fromIndex + 1; j < blocks.length; j++) {
      const c = blocks[j];
      if (c?.type === 'Paragraph' && String(c?.text ?? '').trim().length === 0) continue;
      return c;
    }
    return null;
  };

  const isReferencesHeading = (block: any, index: number): boolean => {
    if (!block || !isHeadingBlock(block)) return false;
    return findNextNonEmptyBlock(index)?.type === 'Reference';
  };

  const getH = (block: any, originalIdx: number): number => {
    if (block?.type === 'TitlePage') return PAGE_CONTENT_HEIGHT;
    // Los fragmentos de bloque divididos llevan su propia altura pre-calculada
    if (typeof block?._splitHeight === 'number') return block._splitHeight;
    const measured = measuredHeights[originalIdx];
    return (measured && measured > 0) ? measured : estimateBlockHeight(block);
  };

  // Divide un bloque en dos partes en límite de palabra para que la primera parte
  // quepa en `availableHeight`. Devuelve [primera, segunda] o null si no se pudo dividir.
  const trySplit = (block: any, originalIdx: number, availableHeight: number): [any, any] | null => {
    if (!isSplittable(block)) return null;
    const text = String(block.text ?? '');
    if (!text.trim()) return null;

    if (block.type === 'Table') {
      const lines = text.split('\n');
      const overhead = 80;
      const tableTotalH = getH(block, originalIdx);

      const dataHeight = Math.max(10, tableTotalH - overhead);
      const spaceForData = availableHeight - overhead;

      // Necesitamos espacio para al menos el overhead + 1 fila mínima
      if (spaceForData < 20) return null;

      // Encontrar el separador de la tabla Markdown
      let sepIdx = -1;
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].includes('|') && lines[i].replace(/[|\s:-]/g, '').length === 0) {
          sepIdx = i;
          break;
        }
      }
      if (sepIdx === -1) sepIdx = 1;

      const dataRowsCount = Math.max(1, lines.length - (sepIdx + 1));

      // Proporción de filas que caben
      const rowsWeCanFit = Math.floor((spaceForData / dataHeight) * dataRowsCount);

      if (rowsWeCanFit < 1 || rowsWeCanFit >= dataRowsCount) return null;

      const splitAt = sepIdx + 1 + rowsWeCanFit;

      const firstPartLines = lines.slice(0, splitAt);
      const secondPartLines = [...lines.slice(0, sepIdx + 1), ...lines.slice(splitAt)];

      const firstH = availableHeight;
      // Añadimos el overhead al second porque volverá a renderizar la cabecera (y la nota si la hubiera, aunque la removemos en el código)
      const secondH = Math.max(50, tableTotalH - spaceForData + overhead * 0.5);

      const first = {
        ...block,
        text: firstPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: firstH,
        metadata: { ...block.metadata, note: undefined }
      };
      const second = {
        ...block,
        text: secondPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: secondH,
        _isContinuation: true,
        metadata: { ...block.metadata, title: undefined }
      };
      return [first, second];
    }

    const linesAvailable = Math.floor(availableHeight / lineH);
    if (linesAvailable < 2) return null; // menos de 2 líneas disponibles: no dividir

    const charLimit = linesAvailable * cpl;
    if (charLimit >= text.length) return null; // cabe completo

    // Retroceder al límite de palabra más cercano
    let splitPos = charLimit;
    while (splitPos > 0 && text[splitPos] !== ' ' && text[splitPos] !== '\n') splitPos--;
    if (splitPos < Math.floor(cpl / 2)) return null; // no encontramos un buen punto de corte

    const firstText = text.slice(0, splitPos).trimEnd();
    const secondText = text.slice(splitPos).trimStart();
    if (!firstText || !secondText) return null;

    const firstH = linesAvailable * lineH;
    const secondH = getH(block, originalIdx) - firstH;

    const first = { ...block, text: firstText, _globalIdx: originalIdx, _splitHeight: firstH, _originalText: text };
    const second = { ...block, text: secondText, _globalIdx: originalIdx, _splitHeight: Math.max(secondH, lineH), _isContinuation: true, _originalText: text };
    return [first, second];
  };

  // Cola de trabajo: preserva el índice original de cada bloque
  const queue: Array<{ block: any; originalIdx: number }> = blocks.map((block, i) => ({ block, originalIdx: i }));
  let qi = 0;

  while (qi < queue.length) {
    const { block, originalIdx } = queue[qi++];

    if (block?.type === 'HeaderImage') continue; // va al header, no al cuerpo

    if (block?.type === 'PageBreak') {
      const cp = pages[pages.length - 1];
      const hasMeaningful = cp.some(b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()));
      if (hasMeaningful) { pages.push([]); currentH = 0; }
      pages[pages.length - 1].push(block);
      continue;
    }

    // APA 7: Tabla de contenido ocupa su propia página
    if (block?.type === 'TableOfContents') {
      const cp = pages[pages.length - 1];
      const hasMeaningful = cp.some(b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()));
      if (hasMeaningful) { pages.push([]); currentH = 0; }
      pages[pages.length - 1].push(block);
      // Forzar página nueva después para que el contenido siguiente no quede en la misma hoja
      pages.push([]);
      currentH = 0;
      continue;
    }

    // APA 7: Referencias empiezan en página nueva
    const startsRef = !referencesSectionStarted && (isReferencesHeading(block, originalIdx) || block?.type === 'Reference');
    if (startsRef) {
      referencesSectionStarted = true;
      const cp = pages[pages.length - 1];
      const hasMeaningful = cp.some(b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()));
      if (hasMeaningful) { pages.push([]); currentH = 0; }
    }

    const h = getH(block, originalIdx);
    const nextItem = queue[qi];
    const nextBlock = nextItem?.block;
    const isHeading = isHeadingBlock(block);
    const isListItem = isListItemBlock(block);
    const needsCompanion = (isHeading || isListItem) && Boolean(nextBlock) &&
      (isHeading || isListItemBlock(nextBlock));
    const needed = h + (needsCompanion ? getH(nextBlock, nextItem.originalIdx) : 0);

    if (currentH + needed > PAGE_CONTENT_HEIGHT && pages[pages.length - 1].length > 0) {
      // Intentar dividir el bloque para aprovechar el espacio restante
      const remaining = PAGE_CONTENT_HEIGHT - currentH;

      // Caso A: heading+compañero no caben juntos → intentar dividir el compañero
      // para que [heading + primera parte del compañero] quepan en esta página.
      if (needsCompanion && nextItem) {
        const companionAvailable = remaining - h;
        if (companionAvailable >= lineH * 2) {
          const companionSplit = trySplit(nextBlock, nextItem.originalIdx, companionAvailable);
          if (companionSplit) {
            const [compFirst, compSecond] = companionSplit;
            pages[pages.length - 1].push(block);
            currentH += h;
            pages[pages.length - 1].push(compFirst);
            pages.push([]);
            currentH = 0;
            // Reemplazar el siguiente item con la segunda parte del compañero
            queue.splice(qi, 1, { block: compSecond, originalIdx: nextItem.originalIdx });
            continue;
          }
        }
      }

      // Caso B: intentar dividir el bloque actual
      const split = trySplit(block, originalIdx, remaining);
      if (split) {
        const [firstPart, secondPart] = split;
        pages[pages.length - 1].push(firstPart);
        pages.push([]);
        currentH = 0;
        // Reencolar la segunda parte para procesar en la nueva página
        queue.splice(qi, 0, { block: secondPart, originalIdx });
      } else {
        // No se puede dividir: saltar a nueva página
        pages.push([]);
        currentH = 0;
        pages[pages.length - 1].push(block);
        currentH += h;
      }
    } else {
      pages[pages.length - 1].push(block);
      currentH += h;
    }
  }
  return pages;
}

function getDocTitle(blocks: any[]): string {
  if (!blocks || blocks.length === 0) return 'Sin documento';
  const tp = blocks.find(b => b.type === 'TitlePage');
  if (tp?.metadata?.title?.trim()) return tp.metadata.title.trim();
  const h = blocks.find(b => b.type === 'Title' || b.type === 'Heading1');
  if (h?.text?.trim()) return h.text.trim();
  return 'Documento sin título';
}

function renderTitlePageValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map(item => renderTitlePageValue(item))
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const named = [record.name, record.fullName, record.full_name, record.displayName]
      .map(candidate => typeof candidate === 'string' ? candidate.trim() : '')
      .find(Boolean);
    if (named) return named;

    const family = typeof record.family === 'string' ? record.family.trim() : '';
    const given = typeof record.given === 'string' ? record.given.trim() : '';
    return [given, family].filter(Boolean).join(' ').trim();
  }

  return typeof value === 'string' ? value.replace(/\*\*/g, '').replace(/\*/g, '').trim() : '';
}

function smartSessionTitle(thread: { role: string; content: string }[]): string {
  const userMsgs = thread.filter(m => m.role === 'user' && m.content && m.content !== '__thinking__' && m.content !== '__searching__' && m.content !== '__verifying__' && m.content !== '__checkpoint__');
  if (userMsgs.length === 0) return 'Nueva sesión';
  let text = userMsgs[0].content.trim().replace(/[.!?\s]+$/, '');
  if (text.length < 22 && userMsgs[1]) {
    const extra = userMsgs[1].content.trim().replace(/[.!?\s]+$/, '');
    text = `${text} · ${extra}`;
  }
  if (text.length > 54) {
    const cut = text.lastIndexOf(' ', 54);
    text = (cut > 15 ? text.slice(0, cut) : text.slice(0, 54)) + '…';
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cloneBlocks<T>(blocks: T): T {
  if (typeof structuredClone === 'function') return structuredClone(blocks);
  return JSON.parse(JSON.stringify(blocks)) as T;
}

function areBlocksEqual(left: any[] | null | undefined, right: any[] | null | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return !left && !right;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function findRelatedComments(solvedComment: { id: string; blockIndices: number[]; status: string }, allComments: { id: string; blockIndices: number[]; status: string }[]): { id: string; blockIndices: number[]; status: string }[] {
  const solvedIndices = new Set(solvedComment.blockIndices);
  const minSolved = Math.min(...solvedComment.blockIndices);
  const maxSolved = Math.max(...solvedComment.blockIndices);
  const NEARBY_RANGE = 3;
  return allComments.filter(c => {
    if (c.id === solvedComment.id || c.status !== 'pending') return false;
    const hasDirect = c.blockIndices.some(i => solvedIndices.has(i));
    if (hasDirect) return true;
    const minC = Math.min(...c.blockIndices);
    const maxC = Math.max(...c.blockIndices);
    return maxC >= minSolved - NEARBY_RANGE && minC <= maxSolved + NEARBY_RANGE;
  });
}

// Embebe los IDs de comentarios directamente en cada bloque al importar
function embedCommentIdsInBlocks(blocks: any[], comments: Comment[]): any[] {
  return blocks.map((block, idx) => {
    const ids = comments.filter(c => c.blockIndices.includes(idx)).map(c => c.id);
    if (ids.length > 0) return { ...block, commentIds: ids };
    return block;
  });
}

// Sincroniza comment.blockIndices leyendo block.commentIds (O(n), sin búsqueda de texto)
function syncCommentIndicesFromBlocks(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  const map = new Map<string, number>();
  blocks.forEach((block, idx) => {
    if (Array.isArray(block.commentIds)) {
      block.commentIds.forEach((id: string) => map.set(id, idx));
    }
  });
  return comments.map(c => {
    const idx = map.get(c.id);
    return idx !== undefined ? { ...c, blockIndices: [idx] } : c;
  });
}

// Fallback por texto: solo se usa si los bloques no tienen commentIds embebidos
function remapCommentBlockIndices(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  // Si los bloques tienen commentIds, usar sincronización directa
  if (blocks.some(b => Array.isArray(b.commentIds))) {
    return syncCommentIndicesFromBlocks(comments, blocks);
  }
  return comments.map(comment => {
    if (!comment.selection) return comment;
    const needle = comment.selection.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
    for (let i = 0; i < blocks.length; i++) {
      const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
      if (blockText.includes(needle)) {
        return { ...comment, blockIndices: [i] };
      }
    }
    if (needle.length >= 20) {
      const shortNeedle = needle.slice(0, 40);
      for (let i = 0; i < blocks.length; i++) {
        const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
        if (blockText.includes(shortNeedle)) {
          return { ...comment, blockIndices: [i] };
        }
      }
    }
    return comment;
  });
}

function createCanvasRevision(blocks: any[], comments: Comment[], source: CanvasRevision['source'], summary: string): CanvasRevision {
  return {
    blocks: cloneBlocks(blocks),
    comments: JSON.parse(JSON.stringify(comments)),
    source,
    summary,
    createdAt: Date.now(),
  };
}
// ─── ChatInputArea: componente aislado para evitar re-renders al escribir ─────
interface ChatInputAreaHandle {
  setValue: (v: string) => void;
}

interface ChatInputAreaProps {
  onSubmit: (message: string) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onValueChange: (v: string) => void;
  isChatting: boolean;
  placeholder: string;
  hasAttachment: boolean;
  onStop: () => void;
}

const ChatInputArea = React.memo(React.forwardRef<ChatInputAreaHandle, ChatInputAreaProps>(function ChatInputArea({
  onSubmit, onPaste, onValueChange, isChatting, placeholder, hasAttachment, onStop,
}, ref) {
  const [value, setValue] = React.useState('');

  React.useImperativeHandle(ref, () => ({ setValue }), []);

  const submit = () => {
    if (!value.trim() && !hasAttachment) return;
    onSubmit(value);
    setValue('');
  };

  return (
    <>
      <textarea
        value={value}
        onChange={(e) => { setValue(e.target.value); onValueChange(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        onPaste={onPaste}
        placeholder={placeholder}
        rows={2}
        className="flex-1 pl-4 pr-12 py-3 bg-neutral-100 border-none rounded-xl text-sm focus:ring-2 focus:ring-blue-500 transition-all font-medium resize-none"
      />
      {isChatting ? (
        <button
          type="button"
          title="Detener generación"
          onClick={onStop}
          className="absolute right-2 top-2 p-2 text-red-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
        >
          <Square className="w-4 h-4 fill-current" />
        </button>
      ) : (
        <button
          type="button"
          onClick={submit}
          disabled={(!value.trim() && !hasAttachment) || isChatting}
          className="absolute right-2 top-2 p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-all disabled:opacity-30"
        >
          <Send className="w-4 h-4" />
        </button>
      )}
    </>
  );
}));
// ─────────────────────────────────────────────────────────────────────────────

function extractTextFromBlocks(blocks: any[]): string {
  return blocks
    .map((b: any) => {
      if (!b.text) return '';
      switch (b.type) {
        case 'ListItem': return `- ${b.text}`;
        case 'PageBreak':
        case 'HeaderImage':
        case 'Figure':
        case 'TitlePage':
        case 'Table':
        case 'chart-request': return '';
        default: return b.text;
      }
    })
    .filter(Boolean)
    .join('\n\n');
}


export default function Home() {
  const [content, setContent] = useState('');
  const [comments, setComments] = useState<Comment[]>([]);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState('');
  const [result, setResult] = useState<{ blocks: any[]; docxUrl?: string } | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatWidth, setChatWidth] = useState(384);
  const chatDragRef = useRef<{ startX: number; startWidth: number; lastWidth?: number } | null>(null);
  const chatSidebarRef = useRef<HTMLElement | null>(null);
  const [chatDropActive, setChatDropActive] = useState(false);
  const [chatThread, setChatThread] = useState<ChatMessage[]>([]);
  const [isChatting, setIsChatting] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const applyApaAbortControllerRef = useRef<AbortController | null>(null);
  const lastSentImagesRef = useRef<{ data: string; mimeType: string }[] | null>(null);
  const solvingCommentRef = useRef<Comment | null>(null);
  const [uploadPendingFile, setUploadPendingFile] = useState<File | null>(null);
  const [showUploadModeDialog, setShowUploadModeDialog] = useState(false);
  // ── Medición real de alturas para paginación fiel ──────────────────────────
  const [blockHeights, setBlockHeights] = useState<number[]>([]);
  const blockMeasureRefs = useRef<(HTMLDivElement | null)[]>([]);
  const relatedCommentsCacheRef = useRef<Comment[]>([]);
  const [autoResolvedIds, setAutoResolvedIds] = useState<Set<string>>(new Set());
  const [canvasHistory, setCanvasHistory] = useState<CanvasRevision[]>([]);
  const [canvasHistoryIndex, setCanvasHistoryIndex] = useState(-1);
  const canvasHistoryRef = useRef<CanvasRevision[]>([]);
  const canvasHistoryIndexRef = useRef(-1);
  const commentsRef = useRef<Comment[]>([]);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string>(() => generateId());
  const [chatView, setChatView] = useState<'chat' | 'history'>('chat');
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [restoreDialog, setRestoreDialog] = useState<{ id: string; label: string; pendingInput?: string; pendingImages?: { name: string; data: string; mimeType: string }[] } | null>(null);
  const [pendingRestoreInput, setPendingRestoreInput] = useState<string | null>(null);
  const [pendingRestoreImages, setPendingRestoreImages] = useState<{ name: string; data: string; mimeType: string }[] | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [expandedThoughts, setExpandedThoughts] = useState<Set<number>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatPdfRef = useRef<HTMLInputElement>(null);
  const chatImageRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [chatAttachment, setChatAttachment] = useState<{ name: string; text: string } | null>(null);
  const [chatImageAttachment, setChatImageAttachment] = useState<{ name: string; data: string; mimeType: string }[]>([]);
  const [isLoadingAttachment, setIsLoadingAttachment] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const [canvasSelection, setCanvasSelection] = useState<{ blockIndices: number[]; selectedText: string } | null>(null);
  const [highlightedBlocks, setHighlightedBlocks] = useState<Set<number>>(new Set());
  const [changedBlockTexts, setChangedBlockTexts] = useState<Map<number, string>>(new Map());
  const [isGeneratingChart, setIsGeneratingChart] = useState(false);
  const [chartGenerationError, setChartGenerationError] = useState<string | null>(null);

  // Refs estables para callbacks del ChatInputArea (evitan re-renders al escribir)
  const chatInputAreaRef = useRef<ChatInputAreaHandle>(null);
  const handleSubmitRef = useRef<(msg: string) => void>(() => { });
  const handlePasteRef = useRef<(e: React.ClipboardEvent<HTMLTextAreaElement>) => void>(() => { });
  const chatInputValueRef = useRef('');
  const stableOnSubmit = useCallback((msg: string) => handleSubmitRef.current(msg), []);
  const stableOnPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => handlePasteRef.current(e), []);
  const stableOnValueChange = useCallback((v: string) => { chatInputValueRef.current = v; }, []);

  // Se eliminó el listener global que limpiaba el resaltado para evitar conflictos con el sidebar.
  // El resaltado ahora es persistente hasta que se selecciona otro comentario o se cierra el documento.

  // ── Settings ────────────────────────────────────────────────
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  type AiProvider = import('@/lib/llm').AiProviderId;
  const [aiProvider, setAiProvider] = useState<AiProvider>(() => {
    if (typeof window !== 'undefined') return (localStorage.getItem('apa-ai-provider') as AiProvider) ?? 'gemini-api';
    return 'gemini-api';
  });
  const [apiKeyInput, setApiKeyInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-gemini-api-key') ?? '';
    return '';
  });
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [githubCopilotTokenInput, setGithubCopilotTokenInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-github-copilot-token') ?? '';
    return '';
  });
  const [githubCopilotAuthState, setGithubCopilotAuthState] = useState<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    expiresAt: number;
    intervalMs: number;
    status: 'idle' | 'authorizing' | 'authorized' | 'expired' | 'denied' | 'error';
    message?: string;
  } | null>(null);
  const githubCopilotPollAbortRef = useRef<AbortController | null>(null);
  const [githubCopilotModel, setGithubCopilotModel] = useState<GitHubCopilotModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_GITHUB_COPILOT_MODEL;
    const stored = localStorage.getItem('apa-github-copilot-model');
    return GITHUB_COPILOT_MODEL_OPTIONS.includes(stored as GitHubCopilotModelId)
      ? stored as GitHubCopilotModelId
      : DEFAULT_GITHUB_COPILOT_MODEL;
  });
  const [claudeCodeSessionId, setClaudeCodeSessionId] = useState<string | undefined>(undefined);
  const [claudeCodePath, setClaudeCodePath] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-claude-code-path') ?? '';
    return '';
  });
  const [claudeCodeModel, setClaudeCodeModel] = useState<ClaudeCodeModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_CLAUDE_CODE_MODEL as ClaudeCodeModelId;
    const stored = localStorage.getItem('apa-claude-code-model');
    return (CLAUDE_CODE_MODEL_OPTIONS as readonly string[]).includes(stored ?? '') ? stored as ClaudeCodeModelId : DEFAULT_CLAUDE_CODE_MODEL as ClaudeCodeModelId;
  });
  const [zaiModel, setZaiModel] = useState<string>(() => {
    if (typeof window === 'undefined') return 'glm-5';
    return localStorage.getItem('apa-zai-model') ?? 'glm-5';
  });
  const [zaiApiKeyInput, setZaiApiKeyInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-zai-api-key') ?? '';
    return '';
  });
  const [codexTokenInput, setCodexTokenInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-token') ?? '';
    return '';
  });
  const [codexModelInput, setCodexModelInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-model') ?? 'gpt-5.4';
    return 'gpt-5.4';
  });
  const [codexReasoningEffort, setCodexReasoningEffort] = useState<CodexReasoningEffort>(() => {
    if (typeof window === 'undefined') return DEFAULT_CODEX_REASONING_EFFORT;
    const stored = localStorage.getItem('apa-codex-reasoning-effort');
    if (stored === 'very_high') {
      localStorage.setItem('apa-codex-reasoning-effort', 'xhigh');
      return 'xhigh';
    }
    return stored === 'low' || stored === 'medium' || stored === 'high' || stored === 'xhigh'
      ? stored
      : DEFAULT_CODEX_REASONING_EFFORT;
  });
  const [codexManagedWebSearchEnabled, setCodexManagedWebSearchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-managed-web-search') !== 'false';
    return true;
  });
  const [codexNativeWebSearchEnabled, setCodexNativeWebSearchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-native-web-search') === 'true';
    return false;
  });
  const [claudeEffortLevel, setClaudeEffortLevel] = useState<'low' | 'normal' | 'high'>(() => {
    if (typeof window === 'undefined') return 'low';
    return (localStorage.getItem('apa-claude-effort-level') as 'low' | 'normal' | 'high') ?? 'low';
  });
  const [cliUseApiForWebTools, setCliUseApiForWebTools] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-cli-use-api-tools') === 'true';
    return false;
  });
  const [cliFallbackToApiEnabled, setCliFallbackToApiEnabled] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-cli-fallback-to-api') === 'true';
    return false;
  });
  const [streamingEnabled, setStreamingEnabled] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-streaming') !== 'false';
    return true;
  });
  const [autoStructureApplyComments, setAutoStructureApplyComments] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-auto-structure-apply-comments') === 'true';
    return false;
  });
  const [useEvaluator, setUseEvaluator] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-evaluator') !== 'false';
    return true;
  });
  const [useCrossRef, setUseCrossRef] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-crossref') !== 'false';
    return true;
  });
  const [useRefCorrection, setUseRefCorrection] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-ref-correction') !== 'false';
    return true;
  });
  const [useCitationCorrection, setUseCitationCorrection] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-citation-correction') !== 'false';
    return true;
  });
  const [autoStructureChunkSize, setAutoStructureChunkSize] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const v = Number(localStorage.getItem('apa-chunk-size'));
      if (v === 3000 || v === 5000 || v === 7000) return v;
    }
    return 3500;
  });
  const [economyMode, setEconomyMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-economy-mode') === 'true';
    return false;
  });
  const [geminiCliFallbackModels, setGeminiCliFallbackModels] = useState<GeminiRestModelId[]>(() => {
    if (typeof window === 'undefined') return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    try {
      const stored = localStorage.getItem('apa-gemini-cli-fallback-models') ?? localStorage.getItem('apa-gemini-api-fallback-models');
      if (!stored) return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
      const filtered = parsed.filter((value): value is GeminiRestModelId => GEMINI_CLI_MODEL_OPTIONS.includes(value));
      return filtered.length > 0 ? Array.from(new Set(filtered)) : [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    } catch {
      return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    }
  });
  const [geminiApiFallbackModels, setGeminiApiFallbackModels] = useState<GeminiRestModelId[]>(() => {
    if (typeof window === 'undefined') return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    try {
      const stored = localStorage.getItem('apa-gemini-api-fallback-models');
      if (!stored) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
      const filtered = parsed.filter((value): value is GeminiRestModelId => GEMINI_CLI_MODEL_OPTIONS.includes(value));
      return filtered.length > 0 ? Array.from(new Set(filtered)) : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    } catch {
      return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    }
  });
  const [webSearchPrimaryModel, setWebSearchPrimaryModel] = useState<WebSearchModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
    const stored = localStorage.getItem('apa-web-search-primary-model');
    return WEB_SEARCH_MODEL_OPTIONS.includes(stored as WebSearchModelId)
      ? stored as WebSearchModelId
      : DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  });
  const [settingsSectionsOpen, setSettingsSectionsOpen] = useState<Record<string, boolean>>({
    provider: true,
    access: true,
    fallback: false,
    behavior: false,
    cache: false,
  });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheActionMessage, setCacheActionMessage] = useState<string | null>(null);
  const canUndoCanvas = canvasHistoryIndex > 0;
  const canRedoCanvas = canvasHistoryIndex >= 0 && canvasHistoryIndex < canvasHistory.length - 1;

  const syncCanvasHistoryState = useCallback((revisions: CanvasRevision[], index: number) => {
    canvasHistoryRef.current = revisions;
    canvasHistoryIndexRef.current = index;
    setCanvasHistory(revisions);
    setCanvasHistoryIndex(index);
    const activeRevision = index >= 0 ? revisions[index] : null;
    if (activeRevision) {
      setResult({ blocks: cloneBlocks(activeRevision.blocks) });
      setComments(JSON.parse(JSON.stringify(activeRevision.comments || [])));
    } else {
      setResult(null);
    }
  }, []);

  const resetCanvasHistory = (blocks: any[] | null | undefined, commentsInRow: Comment[], source: CanvasRevision['source'], summary: string) => {
    if (!blocks || blocks.length === 0) {
      syncCanvasHistoryState([], -1);
      return;
    }
    syncCanvasHistoryState([createCanvasRevision(blocks as any[], commentsInRow, source, summary)], 0);
  };

  const pushCanvasRevision = useCallback((blocks: any[], summary: string, commentsOverride?: Comment[]) => {
    const currentRevisions = canvasHistoryRef.current;
    const currentIndex = canvasHistoryIndexRef.current;
    const truncated = currentIndex >= 0 ? currentRevisions.slice(0, currentIndex + 1) : [];
    const currentRevision = truncated[truncated.length - 1];
    const commentsToStore = commentsOverride || commentsRef.current;

    if (currentRevision && areBlocksEqual(currentRevision.blocks, blocks)) {
      syncCanvasHistoryState(truncated, truncated.length - 1);
      return;
    }

    const nextRevisions = [...truncated, createCanvasRevision(blocks, commentsToStore, 'chat', summary)];
    syncCanvasHistoryState(nextRevisions, nextRevisions.length - 1);
  }, [syncCanvasHistoryState]);

  // Reemplaza la revisión actual en lugar de agregar una nueva.
  // Usado por el generador de gráficas para que el undo salte directamente
  // al estado previo al chart-request, sin pasar por el estado intermedio.
  const replaceCurrentRevision = useCallback((blocks: any[], summary: string, commentsOverride?: Comment[]) => {
    const currentRevisions = canvasHistoryRef.current;
    const currentIndex = canvasHistoryIndexRef.current;
    const commentsToStore = commentsOverride || commentsRef.current;
    if (currentIndex < 0) {
      pushCanvasRevision(blocks, summary, commentsToStore);
      return;
    }
    const updated = [...currentRevisions];
    updated[currentIndex] = createCanvasRevision(blocks, commentsToStore, 'chat', summary);
    syncCanvasHistoryState(updated, currentIndex);
  }, [pushCanvasRevision, syncCanvasHistoryState]);

  const moveCanvasHistory = (direction: 'undo' | 'redo') => {
    const delta = direction === 'undo' ? -1 : 1;
    const nextIndex = canvasHistoryIndexRef.current + delta;
    if (nextIndex < 0 || nextIndex >= canvasHistoryRef.current.length) return;
    syncCanvasHistoryState(canvasHistoryRef.current, nextIndex);
  };

  const saveCheckpoint = () => {
    const id = generateId();
    const count = chatThread.filter(m => m.checkpoint).length + 1;
    const label = `Checkpoint ${count}`;
    setCheckpoints(prev => [...prev, {
      id,
      label,
      createdAt: Date.now(),
      blocks: result?.blocks ? cloneBlocks(result.blocks) : [],
      comments: [...comments],
      chatThread: [...chatThread],
      canvasHistory: [...canvasHistoryRef.current],
      canvasHistoryIndex: canvasHistoryIndexRef.current,
    }]);
    setChatThread(prev => [...prev, { role: 'assistant', content: '__checkpoint__', checkpoint: { id, label } }]);
  };

  const restoreCheckpoint = (checkpointId: string, withChanges: boolean) => {
    const cp = checkpoints.find(c => c.id === checkpointId);
    if (!cp) return;
    const pendingInput = restoreDialog?.pendingInput ?? '';
    const pendingImages = restoreDialog?.pendingImages ?? [];
    // cp.chatThread already ends with the __checkpoint__ message — restore as-is
    setChatThread([...cp.chatThread]);
    if (!withChanges) {
      syncCanvasHistoryState(cp.canvasHistory, cp.canvasHistoryIndex);
      setComments(cp.comments);
    }
    setRestoreDialog(null);
    if (pendingInput) setPendingRestoreInput(pendingInput);
    if (pendingImages.length > 0) setPendingRestoreImages(pendingImages);
  };

  const saveSettings = () => {
    localStorage.setItem('apa-ai-provider', aiProvider);
    localStorage.setItem('apa-gemini-api-key', apiKeyInput.trim());
    localStorage.setItem('apa-github-copilot-token', githubCopilotTokenInput.trim());
    localStorage.setItem('apa-github-copilot-model', githubCopilotModel);
    localStorage.setItem('apa-claude-code-path', claudeCodePath.trim());
    localStorage.setItem('apa-claude-code-model', claudeCodeModel);
    localStorage.setItem('apa-claude-effort-level', claudeEffortLevel);
    fetch('/api/claude-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ effortLevel: claudeEffortLevel }) }).catch(() => { });
    localStorage.setItem('apa-cli-use-api-tools', cliUseApiForWebTools ? 'true' : 'false');
    localStorage.setItem('apa-cli-fallback-to-api', cliFallbackToApiEnabled ? 'true' : 'false');
    localStorage.setItem('apa-streaming', streamingEnabled ? 'true' : 'false');
    localStorage.setItem('apa-auto-structure-apply-comments', autoStructureApplyComments ? 'true' : 'false');
    localStorage.setItem('apa-use-evaluator', useEvaluator ? 'true' : 'false');
    localStorage.setItem('apa-use-crossref', useCrossRef ? 'true' : 'false');
    localStorage.setItem('apa-use-ref-correction', useRefCorrection ? 'true' : 'false');
    localStorage.setItem('apa-use-citation-correction', useCitationCorrection ? 'true' : 'false');
    localStorage.setItem('apa-chunk-size', String(autoStructureChunkSize));
    localStorage.setItem('apa-economy-mode', economyMode ? 'true' : 'false');
    localStorage.setItem('apa-gemini-cli-fallback-models', JSON.stringify(geminiCliFallbackModels));
    localStorage.setItem('apa-gemini-api-fallback-models', JSON.stringify(geminiApiFallbackModels));
    localStorage.setItem('apa-web-search-primary-model', webSearchPrimaryModel);
    localStorage.setItem('apa-codex-managed-web-search', codexManagedWebSearchEnabled ? 'true' : 'false');
    localStorage.setItem('apa-codex-native-web-search', codexNativeWebSearchEnabled ? 'true' : 'false');
    localStorage.setItem('apa-zai-model', zaiModel);
    localStorage.setItem('apa-zai-api-key', zaiApiKeyInput.trim());
    setApiKeySaved(true);
    setTimeout(() => { setApiKeySaved(false); setIsSettingsOpen(false); }, 800);
  };

  const toggleGeminiCliFallbackModel = (model: GeminiRestModelId) => {
    setGeminiCliFallbackModels(prev => {
      const hasModel = prev.includes(model);
      if (hasModel) {
        if (prev.length === 1) return prev;
        return prev.filter(item => item !== model);
      }
      return [...prev, model];
    });
  };

  const setGeminiCliPrimaryModel = (model: GeminiRestModelId) => {
    setGeminiCliFallbackModels(prev => {
      const remaining = prev.filter(item => item !== model);
      return [model, ...remaining];
    });
  };

  const getGeminiCliPrimaryModel = (): GeminiRestModelId => {
    return geminiCliFallbackModels[0] ?? DEFAULT_GEMINI_REST_FALLBACK_MODELS[0];
  };

  const getGeminiCliPreferredWebSearchModel = (): WebSearchModelId => {
    const ordered = [getGeminiCliPrimaryModel(), ...geminiCliFallbackModels.filter(model => model !== getGeminiCliPrimaryModel())];
    const compatible = ordered.find(isWebSearchCompatibleModel);
    return compatible ?? DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  };

  const setGeminiApiPrimaryModel = (model: GeminiRestModelId) => {
    setGeminiApiFallbackModels(prev => {
      const remaining = prev.filter(item => item !== model);
      return [model, ...remaining];
    });
  };

  const getGeminiApiPrimaryModel = (): GeminiRestModelId => {
    return geminiApiFallbackModels[0] ?? DEFAULT_GEMINI_REST_FALLBACK_MODELS[0];
  };

  const getGeminiApiPreferredWebSearchModel = (): WebSearchModelId => {
    const primary = getGeminiApiPrimaryModel();
    const ordered = [primary, ...geminiApiFallbackModels.filter(model => model !== primary)];
    const compatible = ordered.find(isWebSearchCompatibleModel);
    return compatible ?? DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  };

  const toggleSettingsSection = (section: string) => {
    setSettingsSectionsOpen(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const getAuxiliaryApiKey = () => localStorage.getItem('apa-gemini-api-key') ?? '';

  const getEffectiveApiKeyForRequest = () => {
    if (aiProvider === 'gemini-api') return getAuxiliaryApiKey();
    if (aiProvider === 'github-copilot') return getAuxiliaryApiKey();
    if (aiProvider === 'gemini-cli' && (cliUseApiForWebTools || cliFallbackToApiEnabled)) return getAuxiliaryApiKey();
    if (aiProvider === 'zai') return localStorage.getItem('apa-zai-api-key')?.trim() || undefined;
    // Para otros proveedores (claude-code, etc.): enviar la key auxiliar si está configurada,
    // ya que la búsqueda web siempre requiere Gemini API key independientemente del proveedor principal.
    const auxKey = getAuxiliaryApiKey();
    return auxKey || undefined;
  };

  const handleClearCache = async () => {
    setIsClearingCache(true);
    setCacheActionMessage(null);
    try {
      const response = await fetch('/api/clear-cache', { method: 'POST' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'No se pudo limpiar el cache.');
      setCacheActionMessage(payload.message ?? 'Cache limpiado correctamente.');
    } catch (error: any) {
      setCacheActionMessage(error?.message ?? 'No se pudo limpiar el cache.');
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleStartGitHubCopilotLogin = async () => {
    githubCopilotPollAbortRef.current?.abort();
    githubCopilotPollAbortRef.current = null;
    setGithubCopilotAuthState(null);

    try {
      const response = await fetch('/api/github-copilot/device/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'No se pudo iniciar el login con GitHub.');

      const authState = {
        deviceCode: payload.deviceCode as string,
        userCode: payload.userCode as string,
        verificationUri: payload.verificationUri as string,
        expiresAt: Number(payload.expiresAt),
        intervalMs: Math.max(1000, Number(payload.interval ?? 5) * 1000),
        status: 'authorizing' as const,
        message: 'Esperando autorización en GitHub...',
      };

      setGithubCopilotAuthState(authState);

      const abortController = new AbortController();
      githubCopilotPollAbortRef.current = abortController;

      while (!abortController.signal.aborted && Date.now() < authState.expiresAt) {
        await new Promise(resolve => setTimeout(resolve, authState.intervalMs));

        const pollResponse = await fetch('/api/github-copilot/device/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceCode: authState.deviceCode }),
          signal: abortController.signal,
        });
        const pollPayload = await pollResponse.json();
        if (!pollResponse.ok) throw new Error(pollPayload.error ?? 'No se pudo completar el login con GitHub.');

        if (pollPayload.status === 'authorized' && typeof pollPayload.accessToken === 'string') {
          setGithubCopilotTokenInput(pollPayload.accessToken);
          localStorage.setItem('apa-github-copilot-token', pollPayload.accessToken);
          setGithubCopilotAuthState({
            ...authState,
            status: 'authorized',
            message: 'GitHub autorizado. El token OAuth ya quedó cargado en la configuración.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }

        if (pollPayload.status === 'expired') {
          setGithubCopilotAuthState({
            ...authState,
            status: 'expired',
            message: 'El código expiró. Inicia el login otra vez.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }

        if (pollPayload.status === 'denied') {
          setGithubCopilotAuthState({
            ...authState,
            status: 'denied',
            message: 'La autorización fue cancelada en GitHub.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }
      }

      setGithubCopilotAuthState(prev => prev ? {
        ...prev,
        status: 'expired',
        message: 'El código expiró. Inicia el login otra vez.',
      } : prev);
      githubCopilotPollAbortRef.current = null;
    } catch (error: any) {
      if (error?.name === 'AbortError') return;
      setGithubCopilotAuthState(prev => prev ? {
        ...prev,
        status: 'error',
        message: error?.message ?? 'No se pudo iniciar el login con GitHub.',
      } : {
        deviceCode: '',
        userCode: '',
        verificationUri: '',
        expiresAt: 0,
        intervalMs: 5000,
        status: 'error',
        message: error?.message ?? 'No se pudo iniciar el login con GitHub.',
      });
      githubCopilotPollAbortRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      githubCopilotPollAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pendingRestoreInput !== null) {
      chatInputAreaRef.current?.setValue(pendingRestoreInput);
      setPendingRestoreInput(null);
    }
  }, [pendingRestoreInput]);

  useEffect(() => {
    if (pendingRestoreImages !== null) {
      setChatImageAttachment(pendingRestoreImages);
      setPendingRestoreImages(null);
    }
  }, [pendingRestoreImages]);

  useEffect(() => {
    canvasHistoryRef.current = canvasHistory;
  }, [canvasHistory]);

  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  useEffect(() => {
    canvasHistoryIndexRef.current = canvasHistoryIndex;
  }, [canvasHistoryIndex]);

  // Medir alturas reales de bloques después de cada cambio en result.blocks
  // Double-RAF: primer frame garantiza que React commitó el DOM,
  // segundo frame garantiza que el layout está estable antes de medir.
  useEffect(() => {
    if (!result?.blocks?.length) { setBlockHeights([]); return; }
    let raf2: number;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const heights = blockMeasureRefs.current
          .slice(0, result.blocks.length)
          .map(el => (el ? (el.getBoundingClientRect().height || el.offsetHeight || 0) : 0));
        setBlockHeights(heights);
      });
    });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
  }, [result?.blocks]);

  // Interceptar bloques chart-request y resolverlos via /api/generate-chart → Figure
  useEffect(() => {
    if (!result?.blocks) return;
    const chartRequests = result.blocks
      .map((b, i) => ({ block: b, i }))
      .filter(({ block }) => block.type === 'chart-request');
    if (chartRequests.length === 0) return;

    setIsGeneratingChart(true);
    setChartGenerationError(null);
    setChatThread(prev => [...prev, { role: 'assistant', content: '__generating_chart__' }]);

    const resolve = async () => {
      const newBlocks = [...result.blocks];
      const errors: string[] = [];

      for (const { block, i } of chartRequests) {
        try {
          const res = await fetch('/api/generate-chart', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(block.spec ?? {}),
          });
          const json = await res.json();
          if (!res.ok || json.error) {
            errors.push(json.error ?? 'Error desconocido');
            newBlocks[i] = {
              type: 'Figure',
              metadata: {
                title: block.spec?.title ?? 'Figura (error al generar)',
                src: null,
                note: `Error al generar la gráfica: ${json.error ?? 'Error desconocido'}`,
                chartSpec: block.spec, // Guardamos el spec incluso si falló para reintentar
              },
            };
          } else {
            newBlocks[i] = {
              type: 'Figure',
              metadata: {
                title: block.spec?.title ?? '',
                src: json.src,
                note: block.spec?.note ?? json.note ?? null,
                chartSpec: block.spec, // Guardamos el spec original
              },
            };
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Error de red';
          errors.push(msg);
          newBlocks[i] = {
            type: 'Figure',
            metadata: {
              title: block.spec?.title ?? 'Figura (error al generar)',
              src: null,
              note: `Error: ${msg}`,
            },
          };
        }
      }

      replaceCurrentRevision(newBlocks, `Gráfica${chartRequests.length > 1 ? 's' : ''} generada${chartRequests.length > 1 ? 's' : ''} con matplotlib`, commentsRef.current);
      setIsGeneratingChart(false);
      setChatThread(prev => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last?.role === 'assistant' && last.content === '__generating_chart__') {
          next[next.length - 1] = { ...last, content: `Gráfica${chartRequests.length > 1 ? 's' : ''} generada${chartRequests.length > 1 ? 's' : ''} con Python/matplotlib.` };
        }
        return next;
      });
      if (errors.length > 0) setChartGenerationError(errors.join('; '));
    };

    resolve();
  }, [replaceCurrentRevision, result?.blocks]);

  // Cargar sesiones guardadas al iniciar
  useEffect(() => {
    fetch('/api/sessions')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data) && data.length > 0) setSessions(data); })
      .catch(() => {
        // Fallback a localStorage si la API falla
        const stored = localStorage.getItem('apa-sessions');
        if (stored) { try { setSessions(JSON.parse(stored)); } catch { /* ignore */ } }
      });
  }, []);

  // Cerrar menú de adjuntos al hacer clic fuera
  useEffect(() => {
    if (!attachMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [attachMenuOpen]);

  // Extrae base64 → /api/images y devuelve el objeto con refs
  // Usa un caché local (uploadedImageHashesRef) para no reenviar imágenes ya subidas
  const extractImages = useCallback(async (obj: any): Promise<any> => {
    if (typeof obj === 'string') {
      const dataUriMatch = obj.match(/^data:([^;]+);base64,([\s\S]+)$/);
      if (dataUriMatch && obj.length > 2048) {
        const b64data = dataUriMatch[2];
        const mimeType = dataUriMatch[1];
        try {
          // Calcular SHA-256 localmente para evitar el POST si ya se subió
          const encoded = new TextEncoder().encode(b64data);
          const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
          const hash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

          if (uploadedImageHashesRef.current.has(hash)) {
            // Ya está en el servidor — devolver ref sin POST
            return `__IMAGE_REF__${hash}__`;
          }

          const res = await fetch('/api/images', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: b64data, mimeType }),
          });
          if (res.ok) {
            uploadedImageHashesRef.current.add(hash);
            return `__IMAGE_REF__${hash}__`;
          }
        } catch { /* fall through */ }
        return '__IMAGE_STRIPPED__';
      }
      return obj;
    }
    if (Array.isArray(obj)) return Promise.all(obj.map(extractImages));
    if (obj !== null && typeof obj === 'object') {
      const out: any = {};
      await Promise.all(Object.keys(obj).map(async k => { out[k] = await extractImages(obj[k]); }));
      return out;
    }
    return obj;
  }, []);

  const persistSession = useCallback(async (session: any) => {
    try {
      const sessionForSave = await extractImages(session);
      const payload = JSON.stringify(sessionForSave);
      await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: payload });
    } catch { /* too large or network error */ }
  }, [extractImages]);

  // Ref para acceder a la sesión actual desde el listener de teclado
  const pendingSessionRef = useRef<any>(null);

  // Solo guardar checkpoints referenciados en el chatThread (evita acumular cientos de copias)
  const pruneCheckpoints = useCallback((cps: Checkpoint[], thread: typeof chatThread) => {
    const referencedIds = new Set(
      thread.flatMap(m => m.checkpoint?.id ? [m.checkpoint.id] : [])
    );
    return cps.filter(cp => referencedIds.has(cp.id));
  }, []);

  // Caché de hashes de imágenes ya subidas al servidor en esta sesión del navegador
  // Evita reenviar la misma imagen base64 en cada auto-guardado
  const uploadedImageHashesRef = useRef<Set<string>>(new Set());

  // Auto-guardar sesión cuando cambia el hilo de chat (debounced 1.5s para no saturar disco)
  const saveSessionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!currentSessionId || chatThread.length === 0) return;
    setSessions(prev => {
      const existing = prev.find(s => s.id === currentSessionId);
      const session: ChatSession = {
        id: currentSessionId,
        title: smartSessionTitle(chatThread),
        docTitle: getDocTitle(result?.blocks ?? []),
        createdAt: existing?.createdAt ?? Date.now(),
        lastMessageAt: chatThread.length > (existing?.chatThread?.length ?? existing?.messageCount ?? 0)
          ? Date.now()
          : (existing?.lastMessageAt ?? Date.now()),
        blocks: result?.blocks ?? [],
        chatThread,
        canvasHistory: canvasHistory.slice(-20),
        canvasHistoryIndex: Math.min(canvasHistoryIndex, Math.max(0, Math.min(canvasHistory.length, 20) - 1)),
        comments,
        checkpoints: pruneCheckpoints(checkpoints, chatThread),
        rawContent: content,
        favorite: existing?.favorite,
        claudeCodeSessionId: claudeCodeSessionId,
      };
      const idx = prev.findIndex(s => s.id === currentSessionId);
      const updated = idx >= 0
        ? prev.map(s => s.id === currentSessionId ? session : s)
        : [session, ...prev].slice(0, 50);
      pendingSessionRef.current = session;
      if (saveSessionsTimerRef.current) clearTimeout(saveSessionsTimerRef.current);
      saveSessionsTimerRef.current = setTimeout(() => persistSession(session), 1500);
      return updated;
    });
  }, [chatThread, result, currentSessionId, canvasHistory, canvasHistoryIndex, comments, content, checkpoints, claudeCodeSessionId, persistSession, pruneCheckpoints]);

  // Ctrl+S / Cmd+S → guardar inmediatamente sin esperar el debounce
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (!pendingSessionRef.current) return;
        if (saveSessionsTimerRef.current) {
          clearTimeout(saveSessionsTimerRef.current);
          saveSessionsTimerRef.current = null;
        }
        persistSession(pendingSessionRef.current);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [persistSession]);

  const createNewSession = (keepBlocks: boolean) => {
    setCurrentSessionId(generateId());
    setChatThread([]);
    setClaudeCodeSessionId(undefined);
    chatInputAreaRef.current?.setValue('');
    if (!keepBlocks) {
      syncCanvasHistoryState([], -1);
      setContent('');
    } else {
      resetCanvasHistory(result?.blocks ?? [], comments, 'import', 'Documento base de la nueva sesión');
    }
    setChatView('chat');
  };

  const restoreSession = async (session: ChatSession) => {
    let full: ChatSession = session;
    try {
      const res = await fetch(`/api/sessions?id=${encodeURIComponent(session.id)}`);
      if (res.ok) full = await res.json();
    } catch { /* usar datos en memoria */ }

    // Rehydrate image references: __IMAGE_REF__{hash}__ → data URI
    // Step 1: collect all unique hashes
    const collectHashes = (obj: any, out: Set<string>) => {
      if (typeof obj === 'string') {
        const m = obj.match(/^__IMAGE_REF__([a-f0-9]{64})__$/);
        if (m) out.add(m[1]);
      } else if (Array.isArray(obj)) {
        obj.forEach(v => collectHashes(v, out));
      } else if (obj !== null && typeof obj === 'object') {
        Object.values(obj).forEach(v => collectHashes(v, out));
      }
    };
    const hashes = new Set<string>();
    collectHashes(full, hashes);
    // Step 2: fetch all unique images in parallel
    const imageCache: Record<string, string> = {};
    await Promise.all([...hashes].map(async hash => {
      try {
        const r = await fetch(`/api/images?hash=${hash}`);
        if (r.ok) {
          const { data, mimeType } = await r.json();
          imageCache[hash] = `data:${mimeType};base64,${data}`;
        }
      } catch { /* leave as ref */ }
    }));
    // Populate upload cache so extractImages won't re-upload these hashes
    hashes.forEach(h => uploadedImageHashesRef.current.add(h));
    // Step 3: synchronous replacement pass
    const rehydrateImages = (obj: any): any => {
      if (typeof obj === 'string') {
        const m = obj.match(/^__IMAGE_REF__([a-f0-9]{64})__$/);
        return (m && imageCache[m[1]]) ? imageCache[m[1]] : obj;
      }
      if (Array.isArray(obj)) return obj.map(rehydrateImages);
      if (obj !== null && typeof obj === 'object') {
        const out: any = {};
        for (const k of Object.keys(obj)) out[k] = rehydrateImages(obj[k]);
        return out;
      }
      return obj;
    };
    full = rehydrateImages(full);

    const restoredHistory = full.canvasHistory && full.canvasHistory.length > 0
      ? full.canvasHistory
      : (full.blocks && full.blocks.length > 0 ? [createCanvasRevision(full.blocks, full.comments || [], 'chat', 'Documento restaurado')] : []);
    const restoredIndex = restoredHistory.length === 0
      ? -1
      : Math.min(Math.max(full.canvasHistoryIndex ?? restoredHistory.length - 1, 0), restoredHistory.length - 1);

    const currentBlocks = restoredIndex >= 0 ? restoredHistory[restoredIndex].blocks : [];
    const restoredComments = remapCommentBlockIndices(full.comments ?? [], currentBlocks);

    setCurrentSessionId(full.id);
    setChatThread(full.chatThread ?? []);
    setClaudeCodeSessionId(full.claudeCodeSessionId);
    syncCanvasHistoryState(restoredHistory, restoredIndex);
    setComments(restoredComments);
    setCheckpoints(full.checkpoints ?? []);
    setContent(full.rawContent ?? '');
    setChatView('chat');
    setIsChatOpen(true);
    setTimeout(scrollToBottom, 150);
  };

  const deleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSessions(prev => prev.filter(s => s.id !== id));
    fetch(`/api/sessions?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => { });
  };

  const toggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSessions(prev => {
      const updated = prev.map(s => s.id === id ? { ...s, favorite: !s.favorite } : s);
      const session = updated.find(s => s.id === id);
      if (session) {
        fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(session) }).catch(() => { });
      }
      return updated;
    });
  };

  const scrollToBottom = () => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    if (isChatOpen) setTimeout(scrollToBottom, 150);
  }, [isChatOpen]);

  // ── Lógica de Comentarios ──────────────────────────────────────────────────
  const handleSelectComment = (comment: Comment) => {
    // Si ya está seleccionado, lo deseleccionamos (toggle)
    if (selectedCommentId === comment.id) {
      setSelectedCommentId(null);
      setCanvasSelection(null);
      return;
    }

    // No toca highlightedBlocks — ese estado es exclusivo para resaltar cambios del AI
    setSelectedCommentId(comment.id);
    setCanvasSelection({
      blockIndices: comment.blockIndices,
      selectedText: comment.selection,
    });

    // Scroll robusto con reintento si el elemento aún no está en el DOM
    const tryScroll = (attempts = 0) => {
      const element = document.getElementById(`block-${comment.blockIndices[0]}`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (attempts < 5) {
        setTimeout(() => tryScroll(attempts + 1), 100);
      }
    };
    tryScroll();
  };

  const handleSolveComment = (comment: Comment) => {
    solvingCommentRef.current = comment;
    relatedCommentsCacheRef.current = findRelatedComments(comment, comments) as Comment[];
    const promptMsg = `Tengo este comentario: "${comment.text}" sobre el texto seleccionado: "${comment.selection}". ¿Puedes ayudarme a solucionarlo siguiendo las normas APA 7?`;
    chatInputAreaRef.current?.setValue(promptMsg);
    setCanvasSelection({
      blockIndices: comment.blockIndices,
      selectedText: comment.selection,
    });
    setIsChatOpen(true);
    setChatView('chat');
    setTimeout(() => {
      handleChatSubmit(promptMsg);
    }, 100);
  };

  const handleCompleteComment = (comment: Comment) => {
    setComments(prev => prev.map(c => c.id === comment.id ? { ...c, status: 'completed' } : c));
  };
  // ─────────────────────────────────────────────────────────────────────────────

  const processDocxFile = async (file: File, mode: 'default' | 'embedded' | 'plain') => {
    setIsProcessing(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const url = mode === 'default' ? '/api/parse-document' : `/api/parse-document?mode=${mode}`;
      const response = await fetch(url, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) throw new Error('Failed to parse docx');

      const data = await response.json();
      setContent(data.text);
      const importedComments: Comment[] = data.comments && Array.isArray(data.comments)
        ? data.comments.map((c: any, idx: number) => ({
          id: c.id || String(idx),
          text: c.text,
          blockIndices: c.blockIndices,
          selection: c.selection,
          status: c.status || 'pending',
          author: c.author || undefined,
          date: c.date || undefined,
        }))
        : [];
      setComments(importedComments);
      if (data.blocks && data.blocks.length > 0) {
        const blocksWithIds = embedCommentIdsInBlocks(data.blocks, importedComments);
        resetCanvasHistory(blocksWithIds, importedComments, 'import', 'Documento original importado');
        setIsEditorOpen(false);
      } else {
        syncCanvasHistoryState([], -1);
      }
    } catch (error) {
      console.error(error);
      alert('Error al leer el archivo Word.');
    } finally {
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleUploadModeChoice = async (mode: 'embedded' | 'plain') => {
    setShowUploadModeDialog(false);
    if (!uploadPendingFile) return;
    const file = uploadPendingFile;
    setUploadPendingFile(null);
    await processDocxFile(file, mode);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      alert("Por favor sube un archivo Word (.docx)");
      return;
    }

    // Detect if the file has embedded APA blocks (previously exported from this app)
    try {
      const detectFormData = new FormData();
      detectFormData.append('file', file);
      const detectRes = await fetch('/api/parse-document?mode=detect', {
        method: 'POST',
        body: detectFormData,
      });
      if (detectRes.ok) {
        const { hasEmbeddedBlocks } = await detectRes.json();
        if (hasEmbeddedBlocks) {
          if (fileInputRef.current) fileInputRef.current.value = '';
          setUploadPendingFile(file);
          setShowUploadModeDialog(true);
          return;
        }
      }
    } catch {
      // If detection fails, fall through to normal upload
    }

    await processDocxFile(file, 'default');
  };

  const handleApplyAPA = async () => {
    const currentBlocks = result?.blocks ?? [];
    const textToProcess = currentBlocks.length > 0
      ? extractTextFromBlocks(currentBlocks)
      : content.trim();
    if (!textToProcess) return;
    setIsProcessing(true);
    setResult(null);
    setProgressStatus('Iniciando agentes...');

    const abortController = new AbortController();
    applyApaAbortControllerRef.current = abortController;

    try {
      const response = await fetch('/api/format-apa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          text: textToProcess,
          provider: aiProvider,
          apiKey: getEffectiveApiKeyForRequest(),
          githubToken: aiProvider === 'github-copilot' ? githubCopilotTokenInput.trim() : undefined,
          copilotModel: aiProvider === 'github-copilot' ? githubCopilotModel : undefined,
          fallbackModels: aiProvider === 'gemini-cli'
            ? geminiCliFallbackModels
            : aiProvider === 'gemini-api'
              ? geminiApiFallbackModels
              : undefined,
          webSearchPrimaryModel: aiProvider === 'gemini-cli'
            ? getGeminiCliPreferredWebSearchModel()
            : aiProvider === 'gemini-api'
              ? getGeminiApiPreferredWebSearchModel()
              : webSearchPrimaryModel,
          cliFallbackToApiEnabled: aiProvider === 'gemini-cli' ? cliFallbackToApiEnabled : undefined,
          claudeCodePath: aiProvider === 'claude-code' ? claudeCodePath.trim() || undefined : undefined,
          claudeCodeModel: aiProvider === 'claude-code' ? claudeCodeModel : undefined,
          zaiModels: aiProvider === 'zai' ? [zaiModel as any] : undefined,
          webSearchApiKey: aiProvider === 'zai' ? getAuxiliaryApiKey() || undefined : undefined,
          codexToken: aiProvider === 'openai-codex' ? (codexTokenInput.trim() || undefined) : undefined,
          codexModel: aiProvider === 'openai-codex' ? codexModelInput : undefined,
          codexReasoningEffort: aiProvider === 'openai-codex' ? codexReasoningEffort : undefined,
          codexManagedWebSearchEnabled: aiProvider === 'openai-codex' ? codexManagedWebSearchEnabled : undefined,
          codexNativeWebSearchEnabled: aiProvider === 'openai-codex' ? codexNativeWebSearchEnabled : undefined,
          codexNativeWebSearchMode: aiProvider === 'openai-codex' ? 'cached' : undefined,
          applyComments: autoStructureApplyComments && comments.filter(c => c.status === 'pending').length > 0,
          comments: autoStructureApplyComments ? comments.filter(c => c.status === 'pending').map(c => ({ id: c.id, text: c.text, selection: c.selection })) : undefined,
          disableEvaluator: economyMode ? true : !useEvaluator,
          disableEnrichment: economyMode ? true : !useCrossRef,
          disableRefCorrection: economyMode ? true : !useRefCorrection,
          disableCitationCorrection: economyMode ? true : !useCitationCorrection,
          chunkSize: economyMode ? 5000 : autoStructureChunkSize,
        }),
      });

      if (!response.ok || !response.body) throw new Error('Error processing document');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const payload = JSON.parse(line.slice(6));
            if (payload.error) {
              alert('Error del agente: ' + payload.error);
            } else if (payload.status) {
              setProgressStatus(payload.status);
            }
            if (payload.blocks) {
              const newBlocks = payload.blocks;
              setIsEditorOpen(false); // Auto-close editor on first result to show canvas
              const resolvedSet = new Set<string>(Array.isArray(payload.resolvedCommentIds) ? payload.resolvedCommentIds : []);

              // Calcular nuevos comentarios primero para incluirlos en el historial
              const updatedComments = syncCommentIndicesFromBlocks(comments, newBlocks).map(c =>
                resolvedSet.has(c.id) ? { ...c, status: 'completed' as const } : c
              );

              resetCanvasHistory(newBlocks, updatedComments, 'auto-structure', 'Documento autoestructurado');
              setComments(updatedComments);
            }
          } catch {
            // Ignore malformed lines
          }
        }
      }
    } catch (error: any) {
      console.error(error);
      if (error.name === 'AbortError') {
        setProgressStatus('Estructuración cancelada.');
      } else {
        alert('Hubo un error al procesar el documento.');
      }
    } finally {
      setIsProcessing(false);
      setProgressStatus('');
      applyApaAbortControllerRef.current = null;
    }
  };

  const handleChatPdfChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsLoadingAttachment(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch('/api/extract-reference', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) { alert(data.error ?? 'Error al leer el PDF.'); return; }
      setChatAttachment({ name: file.name, text: data.text });
    } catch {
      alert('No se pudo procesar el PDF.');
    } finally {
      setIsLoadingAttachment(false);
      // reset input para permitir re-seleccionar el mismo archivo
      if (chatPdfRef.current) chatPdfRef.current.value = '';
    }
  };

  const handleChatImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;

    files.forEach(file => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result as string;
        if (result) {
          const [meta, data] = result.split(',');
          const mimeType = meta.split(':')[1].split(';')[0];
          setChatImageAttachment(prev => [...prev, { name: file.name, data, mimeType }]);
        }
      };
      reader.readAsDataURL(file);
    });
    if (chatImageRef.current) chatImageRef.current.value = '';
  };

  const handleChatPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const addBlobAsAttachment = (blob: Blob, name?: string) => {
      const finalName = name || `imagen-pegada-${Date.now()}.png`;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const result = ev.target?.result as string;
        if (result) {
          const mimeType = blob.type || 'image/png';
          const data = result.split(',')[1];
          setChatImageAttachment(prev => [...prev, { name: finalName, data, mimeType }]);
        }
      };
      reader.readAsDataURL(blob);
    };

    // Solo interceptar si el portapapeles parece tener imagen (no solo texto plano)
    const syncTypes = Array.from(e.clipboardData?.types ?? []);
    const looksLikeImage = syncTypes.some(t => t.toLowerCase() === 'files' || t.startsWith('image/')) ||
      (syncTypes.includes('text/html') && !syncTypes.includes('text/plain')) ||
      syncTypes.some(t => t.startsWith('application/x-vnd.google'));

    if (!looksLikeImage) return; // dejar pasar texto normal

    const hasDirectImage = Array.from(e.clipboardData?.items ?? []).some(item => item.type.startsWith('image/')) || Array.from(e.clipboardData?.files ?? []).some(file => file.type.startsWith('image/'));
    if (hasDirectImage) {
      handleChatPasteFallback(e);
      return;
    }

    // Intentar navigator.clipboard.read() — accede a todos los formatos
    // incluyendo text/html e image/* que Chrome oculta en clipboardData de textarea
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      e.preventDefault();
      navigator.clipboard.read().then(async (clipItems) => {
        for (const clipItem of clipItems) {
          // 1. Imagen directa (screenshot, archivo de imagen)
          const imageType = clipItem.types.find(t => t.startsWith('image/'));
          if (imageType) {
            const blob = await clipItem.getType(imageType);
            addBlobAsAttachment(blob);
            return;
          }

          // 2. text/html con <img src> (gráfica de Google Forms/Sheets/Docs)
          if (clipItem.types.includes('text/html')) {
            const htmlBlob = await clipItem.getType('text/html');
            const html = await htmlBlob.text();
            // Intentar extraer imagen inline (data:image/...)
            const dataUriMatch = html.match(/src=["'](data:image\/[^"']+)["']/i);
            if (dataUriMatch) {
              const dataUri = dataUriMatch[1];
              const mimeType = dataUri.split(';')[0].split(':')[1];
              const base64 = dataUri.split(',')[1];
              if (base64) {
                const byteChars = atob(base64);
                const byteArr = new Uint8Array(byteChars.length);
                for (let i = 0; i < byteChars.length; i++) byteArr[i] = byteChars.charCodeAt(i);
                addBlobAsAttachment(new Blob([byteArr], { type: mimeType }));
                return;
              }
            }

            // Intentar extraer URL de imagen y proxearla
            const urlMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
            if (urlMatch) {
              const imgUrl = urlMatch[1];
              try {
                const res = await fetch(`/api/image-proxy?url=${encodeURIComponent(imgUrl)}`);
                if (res.ok) {
                  const blob = await res.blob();
                  addBlobAsAttachment(blob);
                  return;
                }
              } catch { /* ignorar */ }
            }
          }
        }
      }).catch(() => {
        handleChatPasteFallback(e);
      });
      return;
    }

    // Fallback si clipboard.read no está disponible
    handleChatPasteFallback(e);
  };

  const handleChatPasteFallback = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    const addFileAsAttachment = (file: File) => {
      const name = file.name && file.name !== 'image.png' ? file.name : `imagen-pegada-${Date.now()}.png`;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const result = ev.target?.result as string;
        if (result) {
          const [meta, data] = result.split(',');
          const mimeType = meta.split(':')[1].split(';')[0];
          setChatImageAttachment(prev => [...prev, { name, data, mimeType }]);
        }
      };
      reader.readAsDataURL(file);
    };

    const items = Array.from(clipboardData.items);

    const imageItem = items.find(item => item.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) { e.preventDefault(); addFileAsAttachment(file); return; }
    }

    const imageFiles = items.filter(i => i.kind === 'file').map(i => i.getAsFile()).filter((f): f is File => f !== null && f.type.startsWith('image/'));
    if (imageFiles.length > 0) { e.preventDefault(); imageFiles.forEach(addFileAsAttachment); return; }

    const dtFiles = Array.from(clipboardData.files).filter(f => f.type.startsWith('image/'));
    if (dtFiles.length > 0) { e.preventDefault(); dtFiles.forEach(addFileAsAttachment); }
  };

  const findBlockElement = (node: Node | null): HTMLElement | null => {
    let el: HTMLElement | null = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
    while (el) {
      if (el.dataset?.blockIndex !== undefined) return el;
      el = el.parentElement;
    }
    return null;
  };

  const handleCanvasMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const selectedText = range.toString().trim();
    if (!selectedText) return;
    const startEl = findBlockElement(range.startContainer);
    const endEl = findBlockElement(range.endContainer);
    if (!startEl || !endEl) return;
    const startIdx = parseInt(startEl.dataset.blockIndex ?? '-1');
    const endIdx = parseInt(endEl.dataset.blockIndex ?? '-1');
    if (startIdx < 0 || endIdx < 0) return;
    const min = Math.min(startIdx, endIdx);
    const max = Math.max(startIdx, endIdx);
    setCanvasSelection({
      blockIndices: Array.from({ length: max - min + 1 }, (_, k) => min + k),
      selectedText,
    });
  };

  const handleChatSubmit = async (message: string) => {
    if ((!message.trim() && !chatAttachment && !chatImageAttachment.length) || isChatting) return;

    const solvingComment = solvingCommentRef.current;
    const relatedComments = relatedCommentsCacheRef.current;
    solvingCommentRef.current = null;
    relatedCommentsCacheRef.current = [];

    const attachment = chatAttachment;
    const baseMsg = message.trim();
    const imageCount = chatImageAttachment.length;
    const userMsg = attachment
      ? `[PDF adjunto: "${attachment.name}"]

${attachment.text.slice(0, 8000)}${baseMsg ? `

${baseMsg}` : ''}`
      : baseMsg || (imageCount > 0 ? `[${imageCount === 1 ? '1 imagen adjunta' : `${imageCount} imágenes adjuntas`}]` : '');

    const capturedSelection = canvasSelection;
    const previousBlocks = result?.blocks ?? [];

    // Auto-checkpoint antes de cada mensaje del usuario (si hay documento)
    if (result?.blocks?.length) {
      saveCheckpoint();
    }

    const displayMsg = attachment
      ? `📎 ${attachment.name}${baseMsg ? ` — ${baseMsg}` : ''}`
      : baseMsg;

    setChatThread(prev => [...prev, {
      role: 'user',
      content: displayMsg,
      selectionPreview: capturedSelection?.selectedText,
      images: chatImageAttachment.length > 0 ? [...chatImageAttachment] : undefined,
    }]);

    // Captured reference to pass onto fetch before setting to null
    const imageToUpload = chatImageAttachment.length > 0 ? chatImageAttachment.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
    if (imageToUpload) lastSentImagesRef.current = imageToUpload; // guardar para resolución de tokens en el cliente

    setChatAttachment(null);
    setChatImageAttachment([]);
    setCanvasSelection(null);
    setIsChatting(true);

    // Crear AbortController para poder cancelar el fetch
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    // Insertar placeholder de pensando — se reemplazará con la respuesta animada
    setChatThread(prev => [...prev, { role: 'assistant', content: '__thinking__' }]);

    try {
      const response = await fetch('/api/chat-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          blocks: result?.blocks ?? [],
          message: userMsg,
          history: chatThread.map(m => ({ role: m.role, content: m.content })),
          provider: aiProvider,
          apiKey: getEffectiveApiKeyForRequest(),
          githubToken: aiProvider === 'github-copilot' ? githubCopilotTokenInput.trim() : undefined,
          copilotModel: aiProvider === 'github-copilot' ? githubCopilotModel : undefined,
          fallbackModels: aiProvider === 'gemini-cli'
            ? geminiCliFallbackModels
            : aiProvider === 'gemini-api'
              ? geminiApiFallbackModels
              : undefined,
          webSearchPrimaryModel: aiProvider === 'gemini-cli'
            ? getGeminiCliPreferredWebSearchModel()
            : aiProvider === 'gemini-api'
              ? getGeminiApiPreferredWebSearchModel()
              : webSearchPrimaryModel,
          cliFallbackToApiEnabled: aiProvider === 'gemini-cli' ? cliFallbackToApiEnabled : undefined,
          claudeCodePath: aiProvider === 'claude-code' ? claudeCodePath.trim() || undefined : undefined,
          claudeCodeModel: aiProvider === 'claude-code' ? claudeCodeModel : undefined,
          claudeCodeSessionId: aiProvider === 'claude-code' ? claudeCodeSessionId : undefined,
          zaiModels: aiProvider === 'zai' ? [zaiModel as any] : undefined,
          webSearchApiKey: aiProvider === 'zai' ? getAuxiliaryApiKey() || undefined : undefined,
          codexToken: aiProvider === 'openai-codex' ? (codexTokenInput.trim() || undefined) : undefined,
          codexModel: aiProvider === 'openai-codex' ? codexModelInput : undefined,
          codexReasoningEffort: aiProvider === 'openai-codex' ? codexReasoningEffort : undefined,
          codexManagedWebSearchEnabled: aiProvider === 'openai-codex' ? codexManagedWebSearchEnabled : undefined,
          codexNativeWebSearchEnabled: aiProvider === 'openai-codex' ? codexNativeWebSearchEnabled : undefined,
          codexNativeWebSearchMode: aiProvider === 'openai-codex' ? 'cached' : undefined,
          streaming: localStorage.getItem('apa-streaming') !== 'false',
          chatImage: imageToUpload ?? [],
          selectionContext: capturedSelection ?? undefined,
          userMemory: (() => { try { return JSON.parse(localStorage.getItem('apa-user-memory') ?? '[]'); } catch { return []; } })(),
          solvingComment: solvingComment ?? undefined,
          relatedComments: relatedComments.length > 0 ? relatedComments : undefined,
          compressedComments: comments.filter(c => c.status === 'pending').map(c => ({ id: c.id, t: c.text.slice(0, 80), b: c.blockIndices })),
          disableEnrichment: economyMode ? true : !useCrossRef,
        }),
      });

      if (!response.ok || !response.body) throw new Error('Failed to chat-edit');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamedText = '';
      let finalExplanation = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const payload = JSON.parse(line.slice(6));

            if (payload.error === 'rate_limit') {
              const wait = payload.waitSeconds ?? 15;
              const msg = `⏳ Límite de velocidad alcanzado. Por favor espera unos ${wait} segundos e intenta de nuevo.`;
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { role: 'assistant', content: msg, thoughts: last?.thoughts };
                return next;
              });
              break;
            }

            if (payload.error) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { role: 'assistant', content: `❌ ${payload.error}`, thoughts: last?.thoughts };
                return next;
              });
              break;
            }

            if (payload.explanation && typeof payload.explanation === 'string') {
              finalExplanation = payload.explanation;
            }

            // Pensamientos del agente (modo legado — acumulados)
            if (payload.thought && typeof payload.thought === 'string') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  next[next.length - 1] = { ...last, thoughts: [...(last.thoughts || []), payload.thought] };
                }
                return next;
              });
              scrollToBottom();
            }

            // Pensamiento en streaming tiempo real (∴ Thinking... estilo Claude Code)
            if (payload.thinking_start) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === 'assistant') {
                  next[next.length - 1] = { ...last, thinkingStream: '' };
                }
                return next;
              });
            }
            if (payload.thinking_delta && typeof payload.thinking_delta === 'string') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === 'assistant') {
                  next[next.length - 1] = { ...last, thinkingStream: (last.thinkingStream ?? '') + payload.thinking_delta };
                }
                return next;
              });
              scrollToBottom();
            }
            if (payload.thinking_end && typeof payload.thinking_end === 'string') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === 'assistant') {
                  next[next.length - 1] = {
                    ...last,
                    thinkingStream: undefined,
                    thoughts: [...(last.thoughts || []), payload.thinking_end],
                  };
                }
                return next;
              });
            }

            // Paso de razonamiento estructurado
            if (payload.reasoning_step) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  const steps = last.reasoningSteps ?? [];
                  const existingIdx = steps.findIndex(
                    (s: ReasoningStep) => s.phase === payload.reasoning_step.phase && s.stepIndex === payload.reasoning_step.stepIndex
                  );
                  const newSteps: ReasoningStep[] = existingIdx >= 0
                    ? [...steps.slice(0, existingIdx), payload.reasoning_step, ...steps.slice(existingIdx + 1)]
                    : [...steps, payload.reasoning_step];
                  next[next.length - 1] = { ...last, reasoningSteps: newSteps };
                }
                return next;
              });
            }

            // Plan de tarea
            if (payload.task_plan) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  next[next.length - 1] = { ...last, taskPlan: payload.task_plan };
                }
                return next;
              });
            }

            // Resultado de verificación
            if (payload.verification_result) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === 'assistant') {
                  next[next.length - 1] = { ...last, verificationResult: payload.verification_result };
                }
                return next;
              });
            }

            // Guardar preferencias del usuario en memoria persistente (con categoría tipificada)
            if (Array.isArray(payload.memory_set) && payload.memory_set.length > 0) {
              try {
                const existing = JSON.parse(localStorage.getItem('apa-user-memory') ?? '[]');
                const updated = payload.memory_set.reduce(
                  (acc: { key: string; value: string; updatedAt: number; category?: string }[], entry: { key: string; value: string; category?: string }) => {
                    const cleaned = acc.filter((e) => e.key !== entry.key);
                    // Inferir categoría si la IA no la declaró explícitamente
                    const category = entry.category ?? inferMemoryCategory(entry.key, entry.value);
                    return [...cleaned, { key: entry.key, value: entry.value, updatedAt: Date.now(), category }];
                  },
                  existing
                );
                localStorage.setItem('apa-user-memory', JSON.stringify(updated.slice(-50)));
              } catch { /* silencioso */ }
            }

            // Delta: texto en tiempo real desde el modelo
            if (payload.delta) {
              streamedText += payload.delta;
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { ...last, role: 'assistant', content: streamedText };
                return next;
              });
              scrollToBottom();
            }

            // Estado de búsqueda web
            if (payload.status === 'searching') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { ...last, role: 'assistant', content: '__searching__' };
                return next;
              });
            }

            // Volver a "pensando" cuando termina la búsqueda
            if (payload.status === 'thinking') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === 'assistant' && last.content === '__searching__') {
                  next[next.length - 1] = { ...last, content: '__thinking__' };
                }
                return next;
              });
            }

            // Estado de verificación de links
            if (payload.status === 'verifying') {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { ...last, role: 'assistant', content: '__verifying__' };
                return next;
              });
            }

            // Bloques finales → actualizar el documento (solo si blocks no es null)
            if (payload.blocks && Array.isArray(payload.blocks)) {
              // Resolver tokens de imagen que el servidor no haya podido resolver
              const savedImgs = lastSentImagesRef.current;
              // Srcs base64 del documento anterior indexadas por posición global del bloque.
              // El token __EXISTING_IMG_N__ usa N = índice global del bloque en el documento.
              const existingSrcs = previousBlocks
                .filter((b: any) => (b.type === 'Figure' || b.type === 'HeaderImage') &&
                  typeof b.metadata?.src === 'string' && b.metadata.src.startsWith('data:'))
                .map((b: any) => b.metadata.src as string);
              const newBlocks: any[] = payload.blocks.map((block: any) => {
                if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
                  const attachedMatch = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
                  if (attachedMatch && savedImgs?.length) {
                    const img = savedImgs[parseInt(attachedMatch[1], 10)];
                    if (img) return { ...block, metadata: { ...block.metadata, src: `data:${img.mimeType};base64,${img.data}` } };
                  }
                  const existingMatch = block.metadata.src.match(/^__EXISTING_IMG_(\d+)__$/);
                  if (existingMatch) {
                    const idx = parseInt(existingMatch[1], 10);
                    // Intento 1: índice global del documento (nuevo comportamiento)
                    const byDocIdx = previousBlocks[idx];
                    if (byDocIdx &&
                      (byDocIdx.type === 'Figure' || byDocIdx.type === 'HeaderImage') &&
                      typeof byDocIdx.metadata?.src === 'string' &&
                      byDocIdx.metadata.src.startsWith('data:')) {
                      return { ...block, metadata: { ...block.metadata, src: byDocIdx.metadata.src } };
                    }
                    // Fallback: resolución secuencial legacy
                    const src = existingSrcs[idx] ?? existingSrcs[0];
                    if (src) return { ...block, metadata: { ...block.metadata, src } };
                  }
                }
                return block;
              });
              const changed = new Set<number>();
              const prevTexts = new Map<number, string>();
              if (newBlocks.length === previousBlocks.length) {
                // Sin inserción/eliminación: comparar por índice directamente
                for (let idx = 0; idx < newBlocks.length; idx++) {
                  if (JSON.stringify(previousBlocks[idx]) !== JSON.stringify(newBlocks[idx])) {
                    changed.add(idx);
                    prevTexts.set(idx, previousBlocks[idx]?.text ?? '');
                  }
                }
              } else {
                // Hay bloques insertados/eliminados: usar set para encontrar solo los genuinamente nuevos o modificados
                const prevKeyMap = new Map<string, string>(); // serialized → text
                for (const b of previousBlocks) prevKeyMap.set(JSON.stringify(b), b?.text ?? '');
                for (let idx = 0; idx < newBlocks.length; idx++) {
                  const key = JSON.stringify(newBlocks[idx]);
                  if (!prevKeyMap.has(key)) {
                    changed.add(idx);
                    // Intentar encontrar el bloque previo con texto más similar (mismo type)
                    const newType = newBlocks[idx]?.type;
                    const sameTypeEntries = previousBlocks.filter((b: any) => b?.type === newType);
                    prevTexts.set(idx, sameTypeEntries.length > 0 ? (sameTypeEntries[0]?.text ?? '') : '');
                  }
                }
              }
              if (changed.size > 0) {
                setHighlightedBlocks(changed);
                setChangedBlockTexts(prevTexts);
              }
              setIsEditorOpen(false);

              // Calcular el estado final de los comentarios para el historial
              const resolvedSet = new Set<string>(
                Array.isArray(payload.resolvedCommentIds) ? payload.resolvedCommentIds : []
              );
              if (solvingComment) resolvedSet.add(solvingComment.id);

              let nextComments = syncCommentIndicesFromBlocks(comments, payload.blocks).map(c =>
                resolvedSet.has(c.id) ? { ...c, status: 'completed' as const } : c
              );

              if (Array.isArray(payload.newComments) && payload.newComments.length > 0) {
                const now = new Date().toLocaleDateString('es-ES');
                const created: Comment[] = payload.newComments.map((c: { text?: string; blockIndices?: number[]; selection?: string }) => ({
                  id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  text: c.text ?? '',
                  blockIndices: Array.isArray(c.blockIndices) ? c.blockIndices : [],
                  selection: c.selection ?? '',
                  status: 'pending' as const,
                  author: 'IA',
                  date: now,
                }));
                nextComments = [...nextComments, ...created];
              }

              if (Array.isArray(payload.editedComments) && payload.editedComments.length > 0) {
                payload.editedComments.forEach((ec: { id: string; text: string }) => {
                  const idx = nextComments.findIndex(c => c.id === ec.id);
                  if (idx !== -1) nextComments[idx] = { ...nextComments[idx], text: ec.text };
                });
              }

              pushCanvasRevision(newBlocks, payload.explanation || finalExplanation || baseMsg || 'Cambio aplicado por el chat', nextComments);
              setComments(nextComments);

              if (Array.isArray(payload.resolvedCommentIds) && payload.resolvedCommentIds.length > 0) {
                setAutoResolvedIds(resolvedSet);
                setTimeout(() => setAutoResolvedIds(new Set()), 3000);
              }
              // Si no llegó ningún delta, mostrar explanation directamente
              if (!streamedText && payload.explanation) {
                setChatThread(prev => {
                  const next = [...prev];
                  const last = next[next.length - 1];
                  next[next.length - 1] = { ...last, role: 'assistant', content: payload.explanation };
                  return next;
                });
                streamedText = payload.explanation;
              }
            }

            if (!payload.blocks && Array.isArray(payload.newComments) && payload.newComments.length > 0) {
              const now = new Date().toLocaleDateString('es-ES');
              const created: Comment[] = payload.newComments.map((c: { text?: string; blockIndices?: number[]; selection?: string }) => ({
                id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                text: c.text ?? '',
                blockIndices: Array.isArray(c.blockIndices) ? c.blockIndices : [],
                selection: c.selection ?? '',
                status: 'pending' as const,
                author: 'IA',
                date: now,
              }));
              setComments(prev => [...prev, ...created]);
            }

            if (!payload.blocks && Array.isArray(payload.editedComments) && payload.editedComments.length > 0) {
              setComments(prev => {
                const updated = [...prev];
                payload.editedComments.forEach((ec: { id: string; text: string }) => {
                  const idx = updated.findIndex(c => c.id === ec.id);
                  if (idx !== -1) updated[idx] = { ...updated[idx], text: ec.text };
                });
                return updated;
              });
            }

            if (!payload.blocks && !streamedText && payload.explanation) {
              setChatThread(prev => {
                const next = [...prev];
                const last = next[next.length - 1];
                next[next.length - 1] = { ...last, role: 'assistant', content: payload.explanation };
                return next;
              });
              streamedText = payload.explanation;
            }

            if (payload.claude_session_id) {
              setClaudeCodeSessionId(payload.claude_session_id);
            }
          } catch { /* ignorar líneas malformadas */ }
        }
      }

      // Si después de todo el stream el último mensaje quedó en estado thinking, poner fallback
      setChatThread(prev => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && (!last.content || last.content === '__thinking__' || last.content === '__searching__' || last.content === '__verifying__')) {
          const next = [...prev];
          next[next.length - 1] = { ...last, role: 'assistant', content: finalExplanation || 'No se aplicaron cambios visibles.' };
          return next;
        }
        return prev;
      });

      setTimeout(scrollToBottom, 100);
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        setChatThread(prev => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && (!last.content || last.content === '__thinking__' || last.content === '__searching__' || last.content === '__verifying__')) {
            const next = [...prev];
            next[next.length - 1] = { role: 'assistant', content: '⏹ Generación cancelada.', thoughts: last.thoughts };
            return next;
          }
          return prev;
        });
      } else {
        console.error(error);
        setChatThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { role: 'assistant', content: 'Lo siento, hubo un error al procesar tu solicitud.', thoughts: last?.thoughts };
          return next;
        });
      }
    } finally {
      abortControllerRef.current = null;
      setIsChatting(false);
    }
  };

  // Actualizar refs en cada render para que los callbacks estables siempre tengan el closure más reciente
  handleSubmitRef.current = handleChatSubmit;
  handlePasteRef.current = handleChatPaste;

  const handleDownloadDocx = async () => {
    if (!result?.blocks) return;

    try {
      const response = await fetch('/api/generate-docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks: result.blocks, comments: comments.filter(c => c.status === 'pending') }),
      });

      if (!response.ok) throw new Error('Error generating DOCX');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Documento_APA7_Estructurado.docx';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error(error);
      alert('Error al generar el archivo DOCX.');
    }
  };

  /** Diff a nivel de palabras: resalta en azul oscuro las palabras nuevas o modificadas.
   *  Usa rangos de caracteres para que renderInline() procese el markdown correctamente. */
  const renderInlineWithDiff = (newText: string, oldText: string): React.ReactNode => {
    if (!oldText) return renderInline(newText);
    // Encontrar todas las palabras (no-whitespace) y sus posiciones en el texto
    const wordRegex = /\S+/g;
    const newWordMatches: { word: string; start: number; end: number }[] = [];
    let wm: RegExpExecArray | null;
    while ((wm = wordRegex.exec(newText)) !== null)
      newWordMatches.push({ word: wm[0], start: wm.index, end: wm.index + wm[0].length });
    const oldWords = (oldText.match(/\S+/g) || []);
    const newWords = newWordMatches.map(w => w.word);
    // LCS para encontrar palabras en común
    const m = oldWords.length, n = newWords.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let ii = 1; ii <= m; ii++)
      for (let jj = 1; jj <= n; jj++)
        dp[ii][jj] = oldWords[ii - 1] === newWords[jj - 1] ? dp[ii - 1][jj - 1] + 1 : Math.max(dp[ii - 1][jj], dp[ii][jj - 1]);
    const commonWordIdx = new Set<number>();
    let ci = m, cj = n;
    while (ci > 0 && cj > 0) {
      if (oldWords[ci - 1] === newWords[cj - 1]) { commonWordIdx.add(cj - 1); ci--; cj--; }
      else if (dp[ci - 1][cj] > dp[ci][cj - 1]) ci--;
      else cj--;
    }
    // Construir segmentos de texto con su flag isNew, luego renderizar con renderInline
    const segments: { text: string; isNew: boolean }[] = [];
    let cursor = 0;
    const push = (text: string, isNew: boolean) => {
      if (!text) return;
      const last = segments[segments.length - 1];
      if (last && last.isNew === isNew) last.text += text;
      else segments.push({ text, isNew });
    };
    for (let wi = 0; wi < newWordMatches.length; wi++) {
      const { start, end } = newWordMatches[wi];
      if (start > cursor) push(newText.slice(cursor, start), false); // espacio previo
      push(newText.slice(start, end), !commonWordIdx.has(wi));
      cursor = end;
    }
    if (cursor < newText.length) push(newText.slice(cursor), false);
    // Renderizar cada segmento: renderInline respeta markdown en cada tramo
    return segments.map((seg, si) =>
      seg.isNew
        ? <mark key={si} style={{ background: 'rgba(79,70,229,0.2)', color: 'inherit', borderRadius: '2px', padding: '0 1px', textDecoration: 'none', fontStyle: 'inherit', fontWeight: 'inherit' }}>{renderInline(seg.text)}</mark>
        : <React.Fragment key={si}>{renderInline(seg.text)}</React.Fragment>
    );
  };

  /** Convierte Markdown inline (*italic*, **bold**, ***bold-italic***) a elementos React. */
  const renderInline = (text: string): React.ReactNode => {
    if (!text) return text;
    // Split on markdown formatting AND URLs (https://...) so DOIs render as clickable links
    const parts = text.split(/(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\n]+\*|_[^_\n]+_|\^[^^]+\^|https?:\/\/[^\s;)>\]]+)/);
    if (parts.length === 1) return text;
    return parts.map((part, i) => {
      if (part.startsWith('***') && part.endsWith('***'))
        return <strong key={i}><em>{part.slice(3, -3)}</em></strong>;
      if (part.startsWith('**') && part.endsWith('**'))
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_')))
        return <em key={i}>{part.slice(1, -1)}</em>;
      if (part.startsWith('^') && part.endsWith('^'))
        return <sup key={i}>{part.slice(1, -1)}</sup>;
      if (part.startsWith('http://') || part.startsWith('https://'))
        return <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: '#0563C1', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>{part}</a>;
      return part;
    });
  };

  const renderBlock = (block: any, index: number, tableNum?: number, figureNum?: number, autoRefHeading?: boolean, diffPrevText?: string) => {
    // APA 7: Times New Roman 12pt, doble espacio, sin espacio extra entre párrafos
    const ri = (text: string) => diffPrevText !== undefined ? renderInlineWithDiff(text, diffPrevText) : renderInline(text);
    const base: React.CSSProperties = {
      fontFamily: "'Times New Roman', 'Times', serif",
      fontSize: '12pt',
      lineHeight: '2',
      marginTop: 0,
      marginRight: 0,
      marginBottom: 0,
      marginLeft: 0,
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      color: '#000',
    };

    switch (block.type) {
      case 'HeaderImage':
        return null; // Se muestra en el encabezado de cada página, no en el cuerpo
      case 'PageBreak':
        return <div key={index} style={{ height: '0px' }} />;
      case 'TitlePage': {
        const m = block.metadata || {};
        // APA 7: título empieza ~3-4 líneas dobles desde el margen superior
        return (
          <div key={index} style={{ ...base, paddingTop: 'calc(3 * 2 * 12pt)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0 }}>
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.title) || 'Sin Título'}</p>
            <p style={{ ...base, textAlign: 'center' }}>&nbsp;</p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.author ?? m.authors) || ''}</p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.affiliation ?? m.institution ?? m.university ?? m.organization) || ''}</p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.course ?? m.subject ?? m.class) || ''}</p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.instructor ?? m.teacher ?? m.professor ?? m.tutor) || ''}</p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>{renderTitlePageValue(m.date ?? m.fecha) || ''}</p>
          </div>
        );
      }
      case 'Title':
      case 'Heading1':
        return <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{ri(block.text)}</p>;
      case 'Heading2':
        return <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: 'left' }}>{ri(block.text)}</p>;
      case 'Heading3':
        return <p key={index} style={{ ...base, fontWeight: 'bold', fontStyle: 'italic', textAlign: 'left' }}>{ri(block.text)}</p>;
      case 'Heading4': {
        // APA 7: inline con el párrafo — "Nombre del Título. Texto continúa..."
        const dot4 = block.text?.indexOf('. ');
        if (dot4 > -1) {
          return (
            <p key={index} style={{ ...base, textIndent: '0.5in' }}>
              <span style={{ fontWeight: 'bold' }}>{ri(block.text.slice(0, dot4 + 1))}</span>
              {ri(block.text.slice(dot4 + 1))}
            </p>
          );
        }
        return <p key={index} style={{ ...base, fontWeight: 'bold', textIndent: '0.5in' }}>{ri(block.text)}</p>;
      }
      case 'Heading5': {
        // APA 7: inline, bold+italic, con sangría
        const dot5 = block.text?.indexOf('. ');
        if (dot5 > -1) {
          return (
            <p key={index} style={{ ...base, textIndent: '0.5in' }}>
              <span style={{ fontWeight: 'bold', fontStyle: 'italic' }}>{ri(block.text.slice(0, dot5 + 1))}</span>
              {ri(block.text.slice(dot5 + 1))}
            </p>
          );
        }
        return <p key={index} style={{ ...base, fontWeight: 'bold', fontStyle: 'italic', textIndent: '0.5in' }}>{ri(block.text)}</p>;
      }
      case 'Abstract': {
        // APA 7: título "Abstract" centrado+negrita, párrafo SIN sangría de primera línea
        const kw = block.metadata?.keywords;
        const kwStr = Array.isArray(kw) ? kw.join(', ') : (typeof kw === 'string' ? kw : '');
        return (
          <div key={index}>
            {!block._isContinuation && (
              <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{block.metadata?.label || 'Resumen'}</p>
            )}
            <p style={{ ...base }}>{ri(block.text)}</p>
            {!block._isContinuation && kwStr && (
              <p style={{ ...base }}>
                <em><strong>Palabras clave:</strong></em>{' '}{kwStr}
              </p>
            )}
          </div>
        );
      }
      case 'TableOfContents': {
        const tocLabel = block.text || (block.metadata?.lang === 'en' ? 'Table of Contents' : 'Tabla de contenido');
        const headingTypes = ['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'];
        const allBlocks = result?.blocks ?? [];
        const tocEntries = allBlocks.map((b: any, idx: number) => ({ block: b, idx })).filter(({ block: b }: { block: any }) => headingTypes.includes(b?.type) && b?.text?.trim());

        // Calcular número de página real para cada heading
        const pages = paginateBlocksWithHeights(allBlocks, blockHeights);
        const blockToPage: Record<number, number> = {};
        pages.forEach((pageBlocks: any[], pIdx: number) => {
          pageBlocks.forEach((b: any) => {
            const globalIdx = allBlocks.indexOf(b);
            if (globalIdx >= 0) blockToPage[globalIdx] = pIdx + 1;
          });
        });

        const indentPx: Record<string, number> = { Heading1: 0, Heading2: 24, Heading3: 48, Heading4: 72, Heading5: 96 };
        return (
          <div key={index} style={{ width: '100%' }}>
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0, marginBottom: '4px' }}>{tocLabel}</p>
            {tocEntries.length === 0 ? (
              <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
                [Agrega títulos al documento para generar la tabla de contenido]
              </p>
            ) : (
              tocEntries.map(({ block: entry, idx: entryIdx }: { block: any, idx: number }, i: number) => {
                const pageNum = blockToPage[entryIdx];
                const leftPad = indentPx[entry.type] ?? 0;
                return (
                  <div key={i} style={{
                    paddingLeft: `${leftPad}px`,
                    paddingRight: '28px',
                    lineHeight: '2',
                    fontFamily: "'Times New Roman', 'Times', serif",
                    fontSize: '12pt',
                    color: '#000',
                    position: 'relative',
                  }}>
                    <div style={{ position: 'absolute', bottom: '8px', left: `${leftPad}px`, right: 0, borderBottom: '1px dotted #000', zIndex: 0 }} />
                    <span style={{ position: 'absolute', bottom: 0, right: 0, zIndex: 2, background: 'white', paddingLeft: '4px', lineHeight: '2' }}>{pageNum ?? '—'}</span>
                    <span style={{ position: 'relative', zIndex: 1, background: 'white', paddingRight: '2px' }}>{entry.text.trim()}</span>
                  </div>
                );
              })
            )}
          </div>
        );
      }
      case 'TableOfFigures': {
        const tofLabel = block.text || (block.metadata?.lang === 'en' ? 'Table of Figures' : 'Tabla de ilustraciones');
        const allBlocks = result?.blocks ?? [];
        const figureEntries = allBlocks
          .map((b: any, idx: number) => ({ block: b, idx }))
          .filter(({ block: b }: { block: any }) => b?.type === 'Figure');

        const pages = paginateBlocksWithHeights(allBlocks, blockHeights);
        const blockToPage: Record<number, number> = {};
        pages.forEach((pageBlocks: any[], pIdx: number) => {
          pageBlocks.forEach((b: any) => {
            const globalIdx = allBlocks.indexOf(b);
            if (globalIdx >= 0) blockToPage[globalIdx] = pIdx + 1;
          });
        });

        return (
          <div key={index} style={{ width: '100%' }}>
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0, marginBottom: '4px' }}>{tofLabel}</p>
            {figureEntries.length === 0 ? (
              <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
                [Agrega ilustraciones al documento para generar la tabla]
              </p>
            ) : (
              figureEntries.map(({ block: entry, idx: entryIdx }: { block: any, idx: number }, i: number) => {
                const pageNum = blockToPage[entryIdx];
                const figTitle = (entry.metadata?.title || entry.text || '').replace(/^(Figura|Figure)\s+\d+[\.:]?\s*/i, '');
                const label = block.metadata?.lang === 'en' ? `Figure ${i + 1}` : `Figura ${i + 1}`;
                return (
                  <div key={i} style={{
                    paddingRight: '28px',
                    lineHeight: '2',
                    fontFamily: "'Times New Roman', 'Times', serif",
                    fontSize: '12pt',
                    color: '#000',
                    position: 'relative',
                  }}>
                    <div style={{ position: 'absolute', bottom: '8px', left: 0, right: 0, borderBottom: '1px dotted #000', zIndex: 0 }} />
                    <span style={{ position: 'absolute', bottom: 0, right: 0, zIndex: 2, background: 'white', paddingLeft: '4px', lineHeight: '2' }}>{pageNum ?? '—'}</span>
                    <span style={{ position: 'relative', zIndex: 1, background: 'white', paddingRight: '2px' }}>
                      <strong>{label}</strong>{figTitle ? <>. <em>{figTitle}</em></> : null}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        );
      }
      case 'BlockQuote':
        return <p key={index} style={{ ...base, paddingLeft: '0.5in' }}>{ri(block.text)}</p>;
      case 'Reference': {
        const referenceWarnings = block.metadata ? getReferenceCanvasWarnings(block.metadata) : [];
        let displayText = block.text ?? '';

        // Sincronizar URL de metadatos con el texto visual del Canvas si la IA no lo escribió explícitamente,
        // garantizando que el usuario vea exactamente los mismos enlaces que se exportarán a Word.
        const urlToAppend = block.metadata?.url || (block.metadata?.doi ? `https://doi.org/${block.metadata.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')}` : null);

        if (urlToAppend) {
          const originalText = block._originalText ?? displayText;
          const cleanOriginal = originalText.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
          const cleanUrl = urlToAppend.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
          const isUrlMissing = !cleanOriginal.includes(cleanUrl);

          if (isUrlMissing && (!block._originalText || block._isContinuation)) {
            displayText = displayText.replace(/\s*\.?\s*$/, '') + '. ' + urlToAppend;
          }
        }

        return (
          <div key={index}>
            {autoRefHeading && (
              <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', marginBottom: 0 }}>Referencias</p>
            )}
            <p style={{ ...base, paddingLeft: '0.5in', textIndent: block._isContinuation ? 0 : '-0.5in', overflowWrap: 'anywhere' }}>{ri(displayText)}</p>
            {referenceWarnings.map((warning, warningIndex) => (
              <p key={warningIndex} style={{ ...base, paddingLeft: '0.5in', textIndent: 0, color: '#92400e', fontSize: '10pt' }}>
                {warning}
              </p>
            ))}
          </div>
        );
      }
      case 'ListItem':
        return (
          <div key={index} style={{ ...base, display: 'flex', alignItems: 'flex-start' }}>
            <span style={{ width: '0.5in', flexShrink: 0 }}>&bull;</span>
            <span style={{ flex: 1 }}>{ri(block.text.replace(/^[•\-]\s*/, ''))}</span>
          </div>
        );
      case 'Table': {
        const rows = parsePipeTableRows(String(block.text ?? ''));
        if (!rows || rows.length === 0) {
          return <p key={index} style={{ ...base, textIndent: '0.5in' }}>{ri(block.text)}</p>;
        }
        // APA 7 §7.14: doble espacio en todo el contenido de la tabla (igual que el DOCX).
        const cellStyle: React.CSSProperties = {
          fontFamily: "'Times New Roman', Times, serif",
          fontSize: '12pt',
          lineHeight: '2',
          padding: '3px 8px',
          verticalAlign: 'top',
          color: '#000',
          wordBreak: 'break-word',
          overflowWrap: 'break-word',
        };
        const dataRows = rows.slice(1);

        // APA 7 §7.14: columnas con datos numéricos se alinean a la derecha.
        // Una columna es numérica si ≥50% de sus celdas de datos contienen solo números
        // (incluyendo negativos, decimales, porcentajes, rangos como "3–5").
        const isNumericPattern = /^[-−]?[\d,]+(\.\d+)?(%|°)?$|^[-−]?\d+[–—-]\d+$|^\.\d+$/;
        const numCols = rows[0].length;
        const isNumericCol = Array.from({ length: numCols }, (_, ci) => {
          if (ci === 0) return false; // stub column always left
          const filled = dataRows.map(r => (r[ci] ?? '').trim()).filter(v => v !== '' && v !== '—' && v !== '-');
          if (filled.length === 0) return false;
          return filled.filter(v => isNumericPattern.test(v)).length / filled.length >= 0.5;
        });

        // Título en Title Case (respeta palabras cortas según APA)
        const titleCaseAPA = (str: string): string => {
          const minor = new Set(['a','an','the','and','but','or','nor','for','so','yet','as','at','by','in','of','on','to','up','via','per']);
          return str.replace(/\S+/g, (word, offset) => {
            const clean = word.replace(/[^a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]/g, '');
            if (offset === 0 || !minor.has(clean.toLowerCase())) {
              return word.charAt(0).toUpperCase() + word.slice(1);
            }
            return word.toLowerCase();
          });
        };

        const rawTitle = String(block.metadata?.title ?? '')
          .replace(/^(Tabla|Table)\s+\d+\s*[.:\-]?\s*/i, '')
          .replace(/\*\*/g, '')
          .replace(/\*/g, '')
          .trim();
        const displayTitle = rawTitle ? titleCaseAPA(rawTitle) : '';

        // Notas específicas (superíndices): metadata.specificNotes = [{sup:'a', text:'...'}, ...]
        const specificNotes: Array<{ sup: string; text: string }> =
          Array.isArray(block?.metadata?.specificNotes) ? block.metadata.specificNotes : [];

        return (
          <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
            {/* Número de tabla: negrita, sin cursiva */}
            {tableNum != null && !block._isContinuation && (
              <p style={{ ...base, fontWeight: 'bold', marginBottom: 0 }}>Tabla {tableNum}</p>
            )}
            {/* Título de tabla: cursiva, title case, sin "Tabla N" */}
            {displayTitle && (
              <p style={{ ...base, fontStyle: 'italic', marginBottom: '4pt' }}>
                {renderInline(displayTitle)}
              </p>
            )}
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', wordWrap: 'break-word' }}>
              <thead>
                <tr>
                  {rows[0].map((cell, cellIndex) => (
                    <th key={cellIndex} style={{
                      ...cellStyle,
                      fontWeight: 'bold',
                      // APA 7: stub izquierda; numéricas derecha; resto centradas.
                      textAlign: isNumericCol[cellIndex] ? 'right' : (cellIndex === 0 ? 'left' : 'center'),
                      borderTop: '1.5px solid #000',
                      borderBottom: '1.5px solid #000',
                    }}>
                      {renderInline(cell)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dataRows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex} style={{
                        ...cellStyle,
                        textAlign: isNumericCol[cellIndex] ? 'right' : (cellIndex === 0 ? 'left' : 'center'),
                        // Solo la última fila lleva borde inferior (APA 7)
                        borderBottom: rowIndex === dataRows.length - 1 ? '1.5px solid #000' : 'none',
                      }}>
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Nota general: "Nota." en cursiva + texto */}
            {block?.metadata?.note && (
              <p style={{ ...base, marginTop: '4pt' }}>
                <em>Nota.</em>{' '}
                {renderInline(
                  String(block.metadata.note)
                    .replace(/^(Nota|Note)\.?\s*/i, '')
                    .replace(/\*\*/g, '')
                    .replace(/\*/g, '')
                    .trim()
                )}
              </p>
            )}
            {/* Notas específicas: superíndices a, b, c... (APA 7 §7.14) */}
            {specificNotes.map((sn, si) => (
              <p key={si} style={{ ...base, marginTop: si === 0 && !block?.metadata?.note ? '4pt' : '0' }}>
                <sup><em>{sn.sup}</em></sup>{' '}
                {renderInline(sn.text)}
              </p>
            ))}
          </div>
        );
      }
      case 'chart-request': {
        return (
          <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt', textAlign: 'center', color: '#6b7280', fontStyle: 'italic' }}>
            ⏳ Generando gráfica con Python/matplotlib…
          </div>
        );
      }
      case 'Figure': {
        const fm = block.metadata || {};
        const isErrorFigure = fm.src == null && typeof fm.note === 'string' && fm.note.startsWith('Error al generar');
        return (
          <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
            {figureNum != null && (
              <p style={{ ...base, fontWeight: 'bold' }}>Figura {figureNum}</p>
            )}
            {fm.title && (
              <p style={{ ...base, fontStyle: 'italic' }}>
                {String(fm.title).replace(/^Figura\s+\d+[\.:]?\s*/i, '').trim()}
              </p>
            )}
            {fm.src
              ? <Image src={fm.src} alt={fm.title || 'Figura'} width={624} height={351} unoptimized style={{ maxWidth: '100%', height: 'auto', display: 'block', marginTop: 0, marginRight: 'auto', marginBottom: 0, marginLeft: 'auto' }} />
              : isErrorFigure
                ? <p style={{ ...base, textAlign: 'center', color: '#ef4444' }}>{fm.note}</p>
                : <p style={{ ...base, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic' }}>[Imagen no disponible]</p>
            }
            {fm.note && !isErrorFigure && (
              <p style={{ ...base }}>
                <em>Nota.</em>{' '}{renderInline(String(fm.note).replace(/^(Nota|Note)\.?\s*/i, ''))}
              </p>
            )}
          </div>
        );
      }
      case 'Equation': {
        const eqText = String(block.text ?? '');
        const eqNum = block.metadata?.number;
        // Convert *var* → \textit{var} and **var** → \mathbf{var} for KaTeX
        const latexText = eqText
          .replace(/\*\*([^*]+)\*\*/g, '\\mathbf{$1}')
          .replace(/\*([^*\n]+)\*/g, '\\textit{$1}');
        let rendered = '';
        try {
          rendered = katex.renderToString(latexText, { displayMode: true, throwOnError: false, trust: true });
        } catch {
          rendered = `<span style="color:red">${eqText}</span>`;
        }
        return (
          <div key={index} style={{ ...base, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', marginTop: '8px', marginBottom: '8px' }}>
            <div dangerouslySetInnerHTML={{ __html: rendered }} />
            {eqNum != null && (
              <span style={{ ...base, position: 'absolute', right: 0, lineHeight: '2' }}>({eqNum})</span>
            )}
          </div>
        );
      }
      case 'Paragraph':
      default: {
        const parsedTable = parsePipeTableRows(String(block.text ?? ''));
        if (parsedTable) {
          return renderBlock({ ...block, type: 'Table', text: String(block.text ?? '') }, index, tableNum);
        }

        // Fallback: bullets inline (• A • B • C)
        const inlineBullets = block.text?.split(/\s*•\s*/).filter((s: string) => s.trim());
        if (inlineBullets && inlineBullets.length > 1) {
          return (
            <div key={index}>
              {inlineBullets.map((item: string, i: number) => (
                <div key={i} style={{ ...base, display: 'flex', paddingLeft: '0.5in' }}>
                  <span style={{ marginRight: '0.3em', flexShrink: 0 }}>&bull;</span>
                  <span>{item}</span>
                </div>
              ))}
            </div>
          );
        }
        return <p key={index} style={{ ...base, textIndent: block._isContinuation ? 0 : '0.5in' }}>{ri(block.text)}</p>;
      }
    }
  };

  const hasGitHubCopilotSession = githubCopilotTokenInput.trim().length > 0 || githubCopilotAuthState?.status === 'authorized';
  const githubCopilotSessionTone = githubCopilotAuthState?.status === 'error'
    ? 'border-red-200 bg-red-50'
    : githubCopilotAuthState?.status === 'expired' || githubCopilotAuthState?.status === 'denied'
      ? 'border-amber-200 bg-amber-50'
      : hasGitHubCopilotSession
        ? 'border-emerald-200 bg-emerald-50'
        : 'border-neutral-200 bg-white';
  const githubCopilotSessionLabel = githubCopilotAuthState?.status === 'authorized'
    ? 'Sesion iniciada'
    : hasGitHubCopilotSession
      ? 'Token cargado'
      : githubCopilotAuthState?.status === 'authorizing'
        ? 'Esperando autorizacion'
        : 'Sin sesion';
  const githubCopilotSessionMessage = githubCopilotAuthState?.status === 'authorized'
    ? (githubCopilotAuthState.message ?? 'La sesion OAuth ya esta activa para Copilot.')
    : hasGitHubCopilotSession
      ? 'Ya hay un token de GitHub cargado en la configuracion. Puedes usar Copilot sin repetir el login.'
      : 'Obtiene un token OAuth compatible con el exchange de Copilot sin usar un PAT.';

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 font-sans selection:bg-blue-200">

      {/* ── Restore Checkpoint Dialog ───────────────────────────────── */}
      {restoreDialog && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl p-6 w-80 flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center shrink-0">
                <History className="w-5 h-5 text-emerald-600" />
              </div>
              <div>
                <p className="font-bold text-neutral-800 text-sm">Restaurar {restoreDialog.label}</p>
                <p className="text-xs text-neutral-500">¿Cómo deseas volver?</p>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => restoreCheckpoint(restoreDialog.id, false)}
                className="flex flex-col items-start gap-0.5 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 hover:bg-emerald-100 transition-all text-left"
              >
                <span className="font-semibold text-emerald-800 text-sm">Sin cambios</span>
                <span className="text-xs text-emerald-600">Vuelve el documento y el chat al estado exacto del checkpoint</span>
              </button>
              <button
                onClick={() => restoreCheckpoint(restoreDialog.id, true)}
                className="flex flex-col items-start gap-0.5 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 hover:bg-blue-100 transition-all text-left"
              >
                <span className="font-semibold text-blue-800 text-sm">Con cambios</span>
                <span className="text-xs text-blue-600">Mantiene los cambios del documento pero regresa el chat a este punto</span>
              </button>
              <button
                onClick={() => setRestoreDialog(null)}
                className="text-xs text-neutral-400 hover:text-neutral-600 py-1 text-center"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Settings Modal ──────────────────────────────────────────── */}
      {isSettingsOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/40 backdrop-blur-[2px] px-4 py-6">
          <div className="min-h-full flex items-start justify-center py-2 sm:items-center">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md h-[calc(100dvh-5rem)] max-h-[calc(100dvh-5rem)] p-6 flex min-h-0 flex-col gap-5 overflow-hidden">
              {/* Header */}
              <div className="shrink-0 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Configuración de IA</h2>
                <button onClick={() => setIsSettingsOpen(false)} className="p-1 rounded-lg text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 transition-all">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 space-y-3">
                <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                  <button
                    onClick={() => toggleSettingsSection('provider')}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
                  >
                    <div>
                      <p className="text-sm font-medium">Proveedor</p>
                      <p className="text-xs text-neutral-500">{aiProvider === 'gemini-api' ? 'Gemini API oficial' : aiProvider === 'gemini-cli' ? 'Gemini CLI (OAuth)' : aiProvider === 'claude-code' ? 'Claude Code (CLI local)' : aiProvider === 'openai-codex' ? 'GPT Codex (ChatGPT backend)' : 'GitHub Copilot (VS Code / OpenAI-compatible)'}</p>
                    </div>
                    <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.provider ? 'rotate-180' : ''}`} />
                  </button>
                  {settingsSectionsOpen.provider && (
                    <div className="px-4 pb-4 flex flex-col gap-2 border-t border-neutral-100">
                      <label className="flex items-start gap-3 p-3 mt-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="gemini-api"
                          checked={aiProvider === 'gemini-api'}
                          onChange={() => setAiProvider('gemini-api')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">Gemini API oficial</p>
                          <p className="text-xs text-neutral-500">Usa tu propia API key de Google AI Studio, sin límites de OAuth.</p>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="gemini-cli"
                          checked={aiProvider === 'gemini-cli'}
                          onChange={() => setAiProvider('gemini-cli')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">Gemini CLI (OAuth)</p>
                          <p className="text-xs text-neutral-500">Usa la sesión iniciada en Gemini CLI. Requiere <span className="bg-neutral-100 px-1 rounded font-mono">gemini auth login</span>.</p>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="github-copilot"
                          checked={aiProvider === 'github-copilot'}
                          onChange={() => setAiProvider('github-copilot')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">GitHub Copilot</p>
                          <p className="text-xs text-neutral-500">Usa el endpoint OpenAI-compatible de Copilot. Puede tomar el token desde el campo, desde GITHUB_TOKEN o GH_TOKEN, o desde un token interno válido en cache.</p>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="claude-code"
                          checked={aiProvider === 'claude-code'}
                          onChange={() => setAiProvider('claude-code')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">Claude Code (CLI local)</p>
                          <p className="text-xs text-neutral-500">Usa la instalación local de Claude Code. Requiere <span className="bg-neutral-100 px-1 rounded font-mono">claude</span> instalado y autenticado con <span className="bg-neutral-100 px-1 rounded font-mono">claude login</span>.</p>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="zai"
                          checked={aiProvider === 'zai'}
                          onChange={() => setAiProvider('zai')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">Zhipu AI (GLM-5)</p>
                          <p className="text-xs text-neutral-500">Usa los modelos GLM-5/GLM-4 de Zhipu AI a través de su API compatible con OpenAI.</p>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 p-3 rounded-xl border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                        <input
                          type="radio"
                          name="provider"
                          value="openai-codex"
                          checked={aiProvider === 'openai-codex'}
                          onChange={() => setAiProvider('openai-codex')}
                          className="mt-0.5 accent-blue-600"
                        />
                        <div>
                          <p className="text-sm font-medium">GPT Codex</p>
                          <p className="text-xs text-neutral-500">Usa el backend de ChatGPT (<span className="bg-neutral-100 px-1 rounded font-mono">chatgpt.com</span>). Requiere un token OAuth de tu cuenta de OpenAI.</p>
                        </div>
                      </label>
                    </div>
                  )}
                </div>

                <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                  <button
                    onClick={() => toggleSettingsSection('access')}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
                  >
                    <div>
                      <p className="text-sm font-medium">Acceso y claves</p>
                      <p className="text-xs text-neutral-500">API key principal o auxiliar según el proveedor.</p>
                    </div>
                    <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.access ? 'rotate-180' : ''}`} />
                  </button>
                  {settingsSectionsOpen.access && (
                    <div className="px-4 pb-4 flex flex-col gap-3 border-t border-neutral-100">
                      {aiProvider === 'github-copilot' && (
                        <>
                          <div className="flex flex-col gap-1.5 mt-3">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="github-copilot-token-input">
                              Token GitHub para Copilot
                            </label>
                            <input
                              id="github-copilot-token-input"
                              type="password"
                              value={githubCopilotTokenInput}
                              onChange={e => setGithubCopilotTokenInput(e.target.value)}
                              placeholder="Opcional: ghu_..., github_pat_..., o déjalo vacío si usas GITHUB_TOKEN / GH_TOKEN"
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                            <p className="text-xs text-neutral-400">La sesión autenticada de la extensión de VS Code no es reutilizable directamente desde esta app. Si el campo está vacío, la app intentará usar GITHUB_TOKEN, GH_TOKEN o un token interno de Copilot todavía válido en cache.</p>
                          </div>

                          <div className={`flex flex-col gap-2 rounded-xl border p-3 transition-colors ${githubCopilotSessionTone}`}>
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2">
                                  <p className="text-sm font-medium text-neutral-700">Login GitHub para Copilot</p>
                                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${hasGitHubCopilotSession ? 'bg-emerald-100 text-emerald-700' : githubCopilotAuthState?.status === 'authorizing' ? 'bg-blue-100 text-blue-700' : 'bg-neutral-100 text-neutral-600'}`}>
                                    {githubCopilotSessionLabel}
                                  </span>
                                </div>
                                <p className="text-xs text-neutral-500">{githubCopilotSessionMessage}</p>
                              </div>
                              <button
                                type="button"
                                onClick={handleStartGitHubCopilotLogin}
                                className={`rounded-lg px-3 py-2 text-sm font-medium text-white transition-colors ${hasGitHubCopilotSession ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'}`}
                              >
                                {hasGitHubCopilotSession ? 'Volver a iniciar' : 'Iniciar login'}
                              </button>
                            </div>

                            {hasGitHubCopilotSession && (
                              <div className="rounded-lg border border-emerald-200 bg-white/80 px-3 py-2 text-sm text-emerald-800">
                                <div className="flex items-center gap-2 font-medium">
                                  <CheckCircle className="h-4 w-4" />
                                  Sesion lista para usar GitHub Copilot
                                </div>
                                <p className="mt-1 text-xs text-emerald-700">
                                  La app ya detecta un token guardado. Solo reinicia el login si quieres reemplazar la sesion actual.
                                </p>
                              </div>
                            )}

                            {githubCopilotAuthState?.userCode && githubCopilotAuthState?.verificationUri && (
                              <div className="rounded-lg bg-blue-50 border border-blue-100 p-3 text-sm text-neutral-700">
                                <p className="font-medium text-neutral-800">1. Abre este enlace</p>
                                <a
                                  href={githubCopilotAuthState.verificationUri}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-blue-700 underline break-all"
                                >
                                  {githubCopilotAuthState.verificationUri}
                                </a>
                                <p className="mt-2 font-medium text-neutral-800">2. Ingresa este código</p>
                                <p className="mt-1 inline-flex rounded-md bg-white border border-blue-200 px-3 py-2 font-mono text-base tracking-widest">
                                  {githubCopilotAuthState.userCode}
                                </p>
                                <p className="mt-2 text-xs text-neutral-500">{githubCopilotAuthState.message}</p>
                              </div>
                            )}
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="github-copilot-model-input">
                              Modelo de Copilot
                            </label>
                            <select
                              id="github-copilot-model-input"
                              value={githubCopilotModel}
                              onChange={e => setGithubCopilotModel(e.target.value as GitHubCopilotModelId)}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              {GITHUB_COPILOT_MODEL_OPTIONS.map(model => (
                                <option key={model} value={model}>{model}</option>
                              ))}
                            </select>
                            <p className="text-xs text-neutral-400">La disponibilidad real depende de tu plan de Copilot. Si uno falla, cambia a otro del listado.</p>
                          </div>
                        </>
                      )}

                      {aiProvider === 'claude-code' && (
                        <>
                          <div className="flex flex-col gap-1.5 mt-3">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="claude-code-path-input">
                              Ruta al ejecutable <span className="font-mono bg-neutral-100 px-1 rounded">claude</span>
                            </label>
                            <input
                              id="claude-code-path-input"
                              type="text"
                              value={claudeCodePath}
                              onChange={e => setClaudeCodePath(e.target.value)}
                              placeholder="Dejar vacío para usar 'claude' del PATH"
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                            <p className="text-xs text-neutral-400">Si <span className="font-mono">claude</span> está en el PATH puedes dejar este campo vacío. De lo contrario indica la ruta absoluta, ej.: <span className="font-mono">C:\Users\tu\AppData\Roaming\npm\claude.cmd</span></p>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="claude-code-model-input">
                              Modelo Claude Code
                            </label>
                            <select
                              id="claude-code-model-input"
                              value={claudeCodeModel}
                              onChange={e => setClaudeCodeModel(e.target.value as ClaudeCodeModelId)}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              {CLAUDE_CODE_MODEL_OPTIONS.map(model => (
                                <option key={model} value={model}>{model}</option>
                              ))}
                            </select>
                            <p className="text-xs text-neutral-400">Requiere tener ese modelo disponible en tu suscripción de Claude.</p>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="claude-effort-level-input">
                              Nivel de esfuerzo
                            </label>
                            <select
                              id="claude-effort-level-input"
                              value={claudeEffortLevel}
                              onChange={e => setClaudeEffortLevel(e.target.value as 'low' | 'normal' | 'high')}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              <option value="low">Bajo (más barato)</option>
                              <option value="normal">Normal</option>
                              <option value="high">Alto (más costoso)</option>
                            </select>
                            <p className="text-xs text-neutral-400">Controla cuánto razona Claude por respuesta. Se guarda en ~/.claude/settings.json.</p>
                          </div>
                        </>
                      )}

                      {aiProvider === 'gemini-cli' && (
                        <>
                          <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                            <div>
                              <p className="text-sm font-medium">Usar API auxiliar para herramientas web</p>
                              <p className="text-xs text-neutral-500">Permite que Gemini CLI use tu API key solo para búsqueda en internet y herramientas REST que la requieran.</p>
                            </div>
                            <button
                              onClick={() => setCliUseApiForWebTools(v => !v)}
                              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${cliUseApiForWebTools ? 'bg-blue-600' : 'bg-neutral-300'}`}
                            >
                              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${cliUseApiForWebTools ? 'translate-x-5' : 'translate-x-0'}`} />
                            </button>
                          </div>

                          <div className="flex items-center justify-between p-3 rounded-xl border border-neutral-200">
                            <div>
                              <p className="text-sm font-medium">Usar Gemini API si Gemini CLI falla</p>
                              <p className="text-xs text-neutral-500">Si todos los modelos OAuth fallan con límite o indisponibilidad, hace un último intento por Gemini API. Requiere API key auxiliar o GEMINI_API_KEY en el servidor.</p>
                            </div>
                            <button
                              onClick={() => setCliFallbackToApiEnabled(v => !v)}
                              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${cliFallbackToApiEnabled ? 'bg-blue-600' : 'bg-neutral-300'}`}
                            >
                              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${cliFallbackToApiEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </>
                      )}

                      {aiProvider === 'zai' && (
                        <>
                          <div className="flex flex-col gap-1.5 mt-3">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="zai-model-input">
                              Modelo Zhipu AI
                            </label>
                            <select
                              id="zai-model-input"
                              value={zaiModel}
                              onChange={e => setZaiModel(e.target.value)}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              <option value="glm-5">GLM-5 (Razonamiento)</option>
                              <option value="glm-5-turbo">GLM-5 Turbo</option>
                              <option value="glm-4.7">GLM-4.7</option>
                              <option value="glm-4">GLM-4</option>
                            </select>
                            <p className="text-xs text-neutral-400">Modelos de última generación de Zhipu AI con soporte nativo de razonamiento.</p>
                          </div>
                          <div className="flex flex-col gap-1.5 mt-3">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="zai-api-key-input">
                              API Key (Zhipu AI / BigModel)
                            </label>
                            <input
                              id="zai-api-key-input"
                              type="password"
                              value={zaiApiKeyInput}
                              onChange={e => setZaiApiKeyInput(e.target.value)}
                              placeholder="..."
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                            <p className="text-xs text-neutral-400">Añade tu API key de Zhipu AI aquí o en la variable ZAI_API_KEY del servidor.</p>
                          </div>
                        </>
                      )}

                      {aiProvider === 'openai-codex' && (
                        <>
                          <div className="flex flex-col gap-1.5 mt-3">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="codex-model-input">
                              Modelo Codex
                            </label>
                            <select
                              id="codex-model-input"
                              value={codexModelInput}
                              onChange={e => { setCodexModelInput(e.target.value); localStorage.setItem('apa-codex-model', e.target.value); }}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              <option value="gpt-5.4">gpt-5.4</option>
                              <option value="gpt-5.4-mini">gpt-5.4-mini</option>
                              <option value="gpt-5.3-codex">gpt-5.3-codex</option>
                              <option value="gpt-5.3-codex-spark">gpt-5.3-codex-spark</option>
                              <option value="gpt-5.2-codex">gpt-5.2-codex</option>
                              <option value="gpt-5.2">gpt-5.2</option>
                              <option value="gpt-5.1-codex-max">gpt-5.1-codex-max</option>
                              <option value="gpt-5.1-codex-mini">gpt-5.1-codex-mini</option>
                              <option value="gpt-5.3">gpt-5.3</option>
                              <option value="o3">o3</option>
                            </select>
                            <p className="text-xs text-neutral-400">Modelos activos en el backend de ChatGPT (abril 2026). Los modelos GPT-4.1, o4-mini y codex-mini-latest fueron retirados en feb 2026.</p>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="codex-reasoning-effort-input">
                              Nivel de razonamiento
                            </label>
                            <select
                              id="codex-reasoning-effort-input"
                              value={codexReasoningEffort}
                              onChange={e => {
                                const value = e.target.value as CodexReasoningEffort;
                                setCodexReasoningEffort(value);
                                localStorage.setItem('apa-codex-reasoning-effort', value);
                              }}
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
                            >
                              <option value="low">Bajo</option>
                              <option value="medium">Medio</option>
                              <option value="high">Alto</option>
                              <option value="xhigh">Extremadamente alto</option>
                            </select>
                            <p className="text-xs text-neutral-400">Se envía como <span className="font-mono">reasoning.effort</span> al backend de GPT Codex.</p>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="codex-token-input">
                              Token OAuth de OpenAI
                            </label>
                            <input
                              id="codex-token-input"
                              type="password"
                              value={codexTokenInput}
                              onChange={e => { setCodexTokenInput(e.target.value); localStorage.setItem('apa-codex-token', e.target.value); }}
                              placeholder="eyJ... (access_token de ~/.codex/auth.json)"
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                            <p className="text-xs text-neutral-400">
                              Obtén el token ejecutando <span className="font-mono bg-neutral-100 px-1 rounded">codex login</span> y copiando
                              el <span className="font-mono">access_token</span> de <span className="font-mono">~/.codex/auth.json</span>.
                              También se puede configurar via <span className="font-mono bg-neutral-100 px-1 rounded">OPENAI_CODEX_TOKEN</span> en el servidor.
                            </p>
                          </div>
                          <div className="flex items-center justify-between p-3 rounded-xl border border-neutral-200">
                            <div>
                              <p className="text-sm font-medium">Búsqueda web gestionada (Editor)</p>
                              <p className="text-xs text-neutral-500">Permite usar la herramienta web_search del editor (Google/CrossRef) cuando Codex la pida.</p>
                            </div>
                            <button
                              onClick={() => setCodexManagedWebSearchEnabled(v => !v)}
                              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${codexManagedWebSearchEnabled ? 'bg-blue-600' : 'bg-neutral-300'}`}
                            >
                              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${codexManagedWebSearchEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                            </button>
                          </div>
                          <div className="flex items-center justify-between p-3 rounded-xl border border-neutral-200">
                            <div>
                              <p className="text-sm font-medium">Búsqueda web nativa (Codex)</p>
                              <p className="text-xs text-neutral-500">Inyecta el tool nativo web_search en el payload de Codex (modo cached).</p>
                            </div>
                            <button
                              onClick={() => setCodexNativeWebSearchEnabled(v => !v)}
                              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${codexNativeWebSearchEnabled ? 'bg-blue-600' : 'bg-neutral-300'}`}
                            >
                              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${codexNativeWebSearchEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </>
                      )}

                      {(aiProvider === 'gemini-api' || aiProvider === 'github-copilot' || aiProvider === 'claude-code' || aiProvider === 'zai' || aiProvider === 'openai-codex' || (aiProvider === 'gemini-cli' && (cliUseApiForWebTools || cliFallbackToApiEnabled))) && (
                        <>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-sm font-medium text-neutral-700" htmlFor="api-key-input">
                              {aiProvider === 'gemini-api'
                                ? 'API Key (Google AI Studio)'
                                : 'API Key para búsqueda web (Google AI Studio)'}
                            </label>
                            <input
                              id="api-key-input"
                              type="password"
                              value={apiKeyInput}
                              onChange={e => setApiKeyInput(e.target.value)}
                              placeholder="AIzaSy..."
                              className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                            <p className="text-xs text-neutral-400">
                              {aiProvider === 'gemini-api'
                                ? 'Si se deja vacío se usa la variable GEMINI_API_KEY del servidor.'
                                : aiProvider === 'github-copilot'
                                  ? 'Es opcional. Si existe, la app usa Google Search; si no, Copilot sigue pudiendo disparar búsqueda bibliográfica pública para referencias y enlaces.'
                                  : aiProvider === 'openai-codex'
                                    ? 'Es opcional. Si existe, la app usa Google Search para búsqueda web auxiliar junto con GPT Codex.'
                                    : 'Se usará para búsqueda web y, si activas el rescate automático, también como respaldo cuando Gemini CLI no pueda responder.'}
                            </p>
                          </div>

                          {(aiProvider === 'github-copilot' || aiProvider === 'claude-code' || aiProvider === 'zai' || aiProvider === 'openai-codex') && (
                            <div className="flex flex-col gap-1.5">
                              <label className="text-sm font-medium text-neutral-700" htmlFor="web-search-primary-model">
                                Modelo auxiliar para búsquedas web (Google)
                              </label>
                              <select
                                id="web-search-primary-model"
                                value={webSearchPrimaryModel}
                                onChange={e => setWebSearchPrimaryModel(e.target.value as WebSearchModelId)}
                                className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
                              >
                                {WEB_SEARCH_MODEL_OPTIONS.map(model => (
                                  <option key={model} value={model}>{model}</option>
                                ))}
                              </select>
                              <p className="text-xs text-neutral-400">
                                Este selector aplica solo a la búsqueda web auxiliar con tu API key de Google. El modelo de respuesta principal se elige arriba.
                              </p>
                            </div>
                          )}

                          {aiProvider === 'gemini-api' && (
                            <div className="flex flex-col gap-1.5">
                              <label className="text-sm font-medium text-neutral-700" htmlFor="gemini-api-primary-model">
                                Modelo principal de Gemini API (global)
                              </label>
                              <select
                                id="gemini-api-primary-model"
                                value={getGeminiApiPrimaryModel()}
                                onChange={e => setGeminiApiPrimaryModel(e.target.value as GeminiRestModelId)}
                                className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
                              >
                                {GEMINI_REST_MODEL_OPTIONS.map(model => (
                                  <option key={model} value={model}>{model}</option>
                                ))}
                              </select>
                              <p className="text-xs text-neutral-400">
                                Este modelo se usa como prioridad principal para todo el flujo de Gemini API (chat, planificación y redacción). Para búsqueda web se usa automáticamente el primer modelo compatible según este orden.
                              </p>
                            </div>
                          )}

                          {aiProvider === 'gemini-cli' && (
                            <div className="flex flex-col gap-1.5">
                              <label className="text-sm font-medium text-neutral-700" htmlFor="gemini-cli-primary-model">
                                Modelo principal de Gemini CLI (global)
                              </label>
                              <select
                                id="gemini-cli-primary-model"
                                value={getGeminiCliPrimaryModel()}
                                onChange={e => setGeminiCliPrimaryModel(e.target.value as GeminiRestModelId)}
                                className="w-full border border-neutral-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
                              >
                                {GEMINI_CLI_MODEL_OPTIONS
                                  .map(model => (
                                    <option key={model} value={model}>{model}</option>
                                  ))}
                              </select>
                              <p className="text-xs text-neutral-400">
                                Este modelo se usa como prioridad principal para redacción, planificación y herramientas en Gemini CLI. Para búsqueda web se usa automáticamente el primer modelo compatible según este orden.
                              </p>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {aiProvider === 'gemini-cli' && (
                  <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                    <button
                      onClick={() => toggleSettingsSection('fallback')}
                      className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
                    >
                      <div>
                        <p className="text-sm font-medium">Fallback de Gemini CLI</p>
                        <p className="text-xs text-neutral-500">{geminiCliFallbackModels.length} modelo(s) activo(s).</p>
                      </div>
                      <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.fallback ? 'rotate-180' : ''}`} />
                    </button>
                    {settingsSectionsOpen.fallback && (
                      <div className="px-4 pb-4 flex flex-col gap-2 border-t border-neutral-100">
                        <p className="text-xs text-neutral-500 mt-3">Selecciona el orden de modelos que Gemini CLI puede intentar cuando OAuth responda con límite o indisponibilidad. El primero queda como prioridad principal.</p>
                        {GEMINI_CLI_MODEL_OPTIONS
                          .map(model => (
                            <label key={model} className="flex items-start gap-3 p-2 rounded-lg border border-neutral-200 cursor-pointer hover:bg-neutral-50 transition-all">
                              <input
                                type="checkbox"
                                checked={geminiCliFallbackModels.includes(model)}
                                onChange={() => toggleGeminiCliFallbackModel(model)}
                                className="mt-0.5 accent-blue-600"
                              />
                              <div>
                                <p className="text-sm font-medium">{model}</p>
                                <p className="text-xs text-neutral-500">{geminiCliFallbackModels[0] === model ? 'Activo · prioridad alta' : geminiCliFallbackModels.includes(model) ? 'Activo' : 'Desactivado'}</p>
                              </div>
                            </label>
                          ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                  <button
                    onClick={() => toggleSettingsSection('behavior')}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
                  >
                    <div>
                      <p className="text-sm font-medium">Comportamiento</p>
                      <p className="text-xs text-neutral-500">Streaming y forma de respuesta.</p>
                    </div>
                    <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.behavior ? 'rotate-180' : ''}`} />
                  </button>
                  {settingsSectionsOpen.behavior && (
                    <div className="px-4 pb-4 border-t border-neutral-100">
                      <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                        <div>
                          <p className="text-sm font-medium">Respuesta en tiempo real</p>
                          <p className="text-xs text-neutral-500">Muestra el texto mientras se genera. Desactiva si hay errores de JSON.</p>
                        </div>
                        <button
                          onClick={() => setStreamingEnabled(v => !v)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${streamingEnabled ? 'bg-blue-600' : 'bg-neutral-300'}`}
                        >
                          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${streamingEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                        </button>
                      </div>
                      <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                        <div>
                          <p className="text-sm font-medium">Aplicar comentarios en Auto-estructurar</p>
                          <p className="text-xs text-neutral-500">Al auto-estructurar, aplica también las correcciones de los comentarios del documento.</p>
                        </div>
                        <button
                          onClick={() => setAutoStructureApplyComments(v => !v)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${autoStructureApplyComments ? 'bg-blue-600' : 'bg-neutral-300'}`}
                        >
                          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${autoStructureApplyComments ? 'translate-x-5' : 'translate-x-0'}`} />
                        </button>
                      </div>

                      {/* Modo económico */}
                      <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-amber-200 bg-amber-50">
                        <div>
                          <p className="text-sm font-medium">Modo económico</p>
                          <p className="text-xs text-neutral-500">Desactiva Verificador, CrossRef y revisiones de IA. Usa fragmentos de 5 000 caracteres (−67% llamadas).</p>
                        </div>
                        <button
                          onClick={() => setEconomyMode(v => !v)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${economyMode ? 'bg-amber-500' : 'bg-neutral-300'}`}
                        >
                          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${economyMode ? 'translate-x-5' : 'translate-x-0'}`} />
                        </button>
                      </div>

                      {/* Controles individuales — atenuados si modo económico activo */}
                      <div className={economyMode ? 'opacity-40 pointer-events-none' : ''}>
                        <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                          <div>
                            <p className="text-sm font-medium">Verificador de estructura</p>
                            <p className="text-xs text-neutral-500">Audita el resultado del Actor (1 llamada IA por fragmento). Desactívalo para mayor velocidad.</p>
                          </div>
                          <button
                            onClick={() => setUseEvaluator(v => !v)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${useEvaluator ? 'bg-blue-600' : 'bg-neutral-300'}`}
                          >
                            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${useEvaluator ? 'translate-x-5' : 'translate-x-0'}`} />
                          </button>
                        </div>
                        <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                          <div>
                            <p className="text-sm font-medium">Enriquecimiento CrossRef</p>
                            <p className="text-xs text-neutral-500">Consulta CrossRef para completar metadatos de referencias. Sin coste de IA.</p>
                          </div>
                          <button
                            onClick={() => setUseCrossRef(v => !v)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${useCrossRef ? 'bg-blue-600' : 'bg-neutral-300'}`}
                          >
                            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${useCrossRef ? 'translate-x-5' : 'translate-x-0'}`} />
                          </button>
                        </div>
                        <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                          <div>
                            <p className="text-sm font-medium">Revisión de referencias con IA</p>
                            <p className="text-xs text-neutral-500">Corrección APA 7 de la lista de referencias (1 llamada IA total).</p>
                          </div>
                          <button
                            onClick={() => setUseRefCorrection(v => !v)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${useRefCorrection ? 'bg-blue-600' : 'bg-neutral-300'}`}
                          >
                            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${useRefCorrection ? 'translate-x-5' : 'translate-x-0'}`} />
                          </button>
                        </div>
                        <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                          <div>
                            <p className="text-sm font-medium">Revisión de citas con IA</p>
                            <p className="text-xs text-neutral-500">Corrige citas intratextuales contra las referencias finales (1 llamada IA total).</p>
                          </div>
                          <button
                            onClick={() => setUseCitationCorrection(v => !v)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${useCitationCorrection ? 'bg-blue-600' : 'bg-neutral-300'}`}
                          >
                            <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${useCitationCorrection ? 'translate-x-5' : 'translate-x-0'}`} />
                          </button>
                        </div>
                        <div className="flex items-center justify-between p-3 mt-3 rounded-xl border border-neutral-200">
                          <div>
                            <p className="text-sm font-medium">Tamaño de fragmento</p>
                            <p className="text-xs text-neutral-500">Fragmentos más grandes = menos llamadas, menor precisión.</p>
                          </div>
                          <select
                            value={autoStructureChunkSize}
                            onChange={e => setAutoStructureChunkSize(Number(e.target.value))}
                            className="text-sm border border-neutral-300 rounded-lg px-2 py-1 bg-white"
                          >
                            <option value={3000}>3 000 chars (preciso)</option>
                            <option value={5000}>5 000 chars (normal)</option>
                            <option value={7000}>7 000 chars (rápido)</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="shrink-0 rounded-xl border border-neutral-200 overflow-hidden">
                  <button
                    onClick={() => toggleSettingsSection('cache')}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-neutral-50 transition-all"
                  >
                    <div>
                      <p className="text-sm font-medium">Cache del servidor</p>
                      <p className="text-xs text-neutral-500">Limpieza manual de resultados guardados.</p>
                    </div>
                    <ChevronDown className={`w-4 h-4 text-neutral-500 transition-transform ${settingsSectionsOpen.cache ? 'rotate-180' : ''}`} />
                  </button>
                  {settingsSectionsOpen.cache && (
                    <div className="px-4 pb-4 border-t border-neutral-100">
                      <div className="flex flex-col gap-2 p-3 mt-3 rounded-xl border border-neutral-200">
                        <div>
                          <p className="text-sm font-medium">Cache del servidor</p>
                          <p className="text-xs text-neutral-500">Borra los resultados guardados de Auto-Estructurar y revisiones para forzar un reprocesado completo.</p>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <button
                            onClick={handleClearCache}
                            disabled={isClearingCache}
                            className="px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-700 hover:bg-neutral-50 transition-all disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2"
                          >
                            {isClearingCache ? <><Loader2 className="w-4 h-4 animate-spin" /> Limpiando...</> : 'Limpiar cache'}
                          </button>
                          {cacheActionMessage && (
                            <p className="text-xs text-neutral-500 text-right">{cacheActionMessage}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Footer buttons */}
              <div className="shrink-0 flex justify-end gap-2 pt-1">
                <button
                  onClick={() => setIsSettingsOpen(false)}
                  className="px-4 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-700 hover:bg-neutral-50 transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={saveSettings}
                  className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-all flex items-center gap-2"
                >
                  {apiKeySaved ? <><CheckCircle className="w-4 h-4" /> Guardado</> : 'Guardar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <header className="bg-white border-b border-neutral-200 sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <FileText className="text-blue-600 w-6 h-6" />
            <h1 className="text-xl font-semibold tracking-tight">APA 7 Canvas <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded-full ml-2">Agents</span></h1>
          </div>
          <div className="flex items-center space-x-4">
            <a
              href="/APASeventhEdition.xsl"
              download
              className="text-sm text-neutral-500 hover:text-neutral-900 transition-colors"
            >
              Descargar Archivo .xsl
            </a>

            <input
              type="file"
              accept=".docx"
              className="hidden"
              ref={fileInputRef}
              onChange={handleFileUpload}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="bg-neutral-100 hover:bg-neutral-200 text-neutral-700 px-4 py-2 rounded-lg font-medium transition-all flex items-center space-x-2 border border-neutral-300"
              title="Subir documento Word (.docx)"
            >
              <Upload className="w-4 h-4" />
              <span>Subir Archivo</span>
            </button>

            {isProcessing && applyApaAbortControllerRef.current ? (
              <button
                onClick={() => {
                  applyApaAbortControllerRef.current?.abort();
                  applyApaAbortControllerRef.current = null;
                  setIsProcessing(false);
                  setProgressStatus('Cancelado.');
                }}
                className="bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg font-medium shadow-sm transition-all flex items-center space-x-2"
              >
                <X className="w-4 h-4" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                onClick={handleApplyAPA}
                disabled={isProcessing || (!content.trim() && !(result?.blocks?.length))}
                className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg font-medium shadow-sm transition-all flex items-center space-x-2"
              >
                {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                <span>Auto-Estructurar</span>
              </button>
            )}

            <div className="h-8 w-px bg-neutral-200 mx-2" />

            <button
              onClick={() => setIsEditorOpen(!isEditorOpen)}
              className={`p-2 rounded-lg border transition-all ${isEditorOpen ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-white border-neutral-300 text-neutral-700 hover:bg-neutral-50'}`}
              title="Alternar Editor de Texto"
            >
              <FileText className="w-5 h-5" />
            </button>

            <button
              onClick={() => setIsChatOpen(!isChatOpen)}
              className={`p-2 rounded-lg border transition-all ${isChatOpen ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-white border-neutral-300 text-neutral-700 hover:bg-neutral-50'}`}
              title="Abrir Chat con IA"
            >
              <MessageSquare className="w-5 h-5" />
            </button>

            <button
              onClick={() => setIsSettingsOpen(true)}
              className="p-2 rounded-lg border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 transition-all"
              title="Configuración"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex h-[calc(100vh-4rem)] overflow-hidden bg-neutral-100">
        {/* Left Sidebar: Original Text Editor */}
        {isEditorOpen && (
          <aside className="w-80 border-r border-neutral-200 bg-white flex flex-col animate-in slide-in-from-left duration-300">
            <div className="p-4 border-b border-neutral-200 bg-neutral-50 flex items-center justify-between">
              <h2 className="text-xs font-bold text-neutral-500 uppercase tracking-widest">Texto Original</h2>
              <button onClick={() => setIsEditorOpen(false)} className="text-neutral-400 hover:text-neutral-600 lg:hidden">
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              className="flex-1 p-4 resize-none focus:outline-none text-neutral-700 leading-relaxed text-sm bg-neutral-50/30"
              placeholder="Pega aquí el texto..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </aside>
        )}

        {/* Main Content: The Canvas */}
        <section className="flex-1 overflow-y-auto flex flex-col items-center bg-neutral-200 py-8 px-4" onMouseUp={handleCanvasMouseUp} onClick={() => { if (highlightedBlocks.size > 0) { setHighlightedBlocks(new Set()); setChangedBlockTexts(new Map()); } }}>

          {/* Barra superior con título y botón de exportar */}
          <div className="w-full max-w-204 flex items-center justify-between mb-6">
            <h2 className="text-xs font-semibold text-neutral-400 uppercase tracking-widest">Vista Estructural APA 7</h2>
            <div className="flex items-center gap-2">
              <button
                onClick={() => moveCanvasHistory('undo')}
                disabled={!canUndoCanvas}
                className="text-sm flex items-center gap-2 bg-white/90 text-neutral-700 px-3 py-2 rounded-full border border-neutral-300 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-sm"
                title="Deshacer cambio aplicado por el chat"
              >
                <Undo2 className="w-4 h-4" />
                <span>Retroceder</span>
              </button>
              <button
                onClick={() => moveCanvasHistory('redo')}
                disabled={!canRedoCanvas}
                className="text-sm flex items-center gap-2 bg-white/90 text-neutral-700 px-3 py-2 rounded-full border border-neutral-300 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-sm"
                title="Rehacer cambio aplicado por el chat"
              >
                <Redo2 className="w-4 h-4" />
                <span>Adelantar</span>
              </button>
              {result && (
                <button
                  onClick={handleDownloadDocx}
                  className="text-sm flex items-center space-x-2 bg-blue-600 text-white px-4 py-2 rounded-full hover:bg-blue-700 font-semibold transition-all shadow-sm"
                >
                  <Download className="w-4 h-4" />
                  <span>Exportar a Word</span>
                </button>
              )}
            </div>
          </div>

          {/* Overlay de carga flotante */}
          {isProcessing && (
            <div
              className="fixed top-16 left-0 right-0 bottom-0 z-50 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(40,40,40,0.6)', backdropFilter: 'blur(3px)' }}
            >
              <div className="bg-white p-8 rounded-2xl shadow-2xl border border-neutral-100 flex flex-col items-center">
                <Loader2 className="w-12 h-12 text-blue-600 animate-spin mb-6" />
                <p className="text-neutral-700 font-bold text-lg text-center mb-2">IA en Movimiento</p>
                {progressStatus && (
                  <motion.div
                    key={progressStatus}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="text-xs text-blue-600 text-center font-mono bg-blue-50 border border-blue-100 px-4 py-2 rounded-full flex items-center space-x-2"
                  >
                    <span className="w-2 h-2 bg-blue-400 rounded-full animate-pulse" />
                    <span>{progressStatus}</span>
                  </motion.div>
                )}
              </div>
            </div>
          )}

          {/* Error al generar gráfica */}
          {chartGenerationError && !isGeneratingChart && (
            <div className="fixed bottom-6 right-6 z-50 max-w-sm bg-red-50 border border-red-200 rounded-xl px-4 py-3 shadow-lg flex items-start gap-3">
              <span className="text-red-500 text-lg">⚠</span>
              <div>
                <p className="text-sm font-semibold text-red-700">Error al generar la gráfica</p>
                <p className="text-xs text-red-600 mt-0.5">{chartGenerationError}</p>
              </div>
              <button
                onClick={() => setChartGenerationError(null)}
                className="ml-auto text-red-400 hover:text-red-600 text-xs"
              >✕</button>
            </div>
          )}

          {/* Contenedor de medición oculto — renderiza todos los bloques con el ancho
              exacto del área de contenido para medir alturas reales antes de paginar */}
          {result?.blocks && (
            <div
              style={{
                position: 'fixed',
                top: 0,
                left: '-9999px',
                visibility: 'hidden',
                pointerEvents: 'none',
                width: `${PAGE_CONTENT_WIDTH}px`,
                fontFamily: "'Times New Roman', 'Times', serif",
                fontSize: '12pt',
                lineHeight: '2',
                color: '#000',
              }}
              aria-hidden="true"
            >
              {result.blocks.map((block, i) => (
                <div key={`measure-${i}`} ref={el => { blockMeasureRefs.current[i] = el; }}>
                  {renderBlock(block, i, undefined)}
                </div>
              ))}
            </div>
          )}

          {/* Hojas de documento (multi-página estilo Word) */}
          {result?.blocks ? (
            paginateBlocksWithHeights(result.blocks, blockHeights).map((pageBlocks: any[], pageIndex: number) => (
              <div
                key={pageIndex}
                className="flex gap-12 mb-12 animate-in fade-in duration-500"
              >
                {/* La Hoja Blanca */}
                <div
                  className="w-204 min-h-264 bg-white shadow-[0_4px_32px_rgba(0,0,0,0.15)] border border-neutral-200 relative shrink-0"
                  style={{ padding: '1in' }}
                >
                  {/* Logo en encabezado (HeaderImage) */}
                  {(() => {
                    const headerBlock = result.blocks.find((b: any) => b.type === 'HeaderImage');
                    const src = headerBlock?.metadata?.src;
                    if (!src || src.startsWith('__')) return null; // token sin resolver → no mostrar ícono roto
                    if (pageIndex === 0 && headerBlock?.metadata?.excludeFirstPage) return null;
                    return (
                      <Image
                        src={src}
                        alt="Logo encabezado"
                        width={96}
                        height={46}
                        unoptimized
                        style={{
                          position: 'absolute',
                          top: '0.35in',
                          left: '1in',
                          height: '0.48in',
                          width: 'auto',
                          objectFit: 'contain',
                        }}
                      />
                    );
                  })()}
                  {/* Número de página */}
                  <div style={{
                    position: 'absolute',
                    top: '0.5in',
                    right: '1in',
                    fontFamily: "'Times New Roman', serif",
                    fontSize: '12pt',
                    lineHeight: '1',
                    color: '#000',
                  }}>
                    {pageIndex + 1}
                  </div>

                  <div className="w-full text-neutral-800 relative">
                    <div className="space-y-0">
                      {(() => {
                        // Mapas por índice (no por referencia) para soportar bloques divididos (_globalIdx)
                        const tableNumByIdx = new Map<number, number>();
                        let tCount = 0;
                        const figureNumByIdx = new Map<number, number>();
                        let fCount = 0;
                        for (let bi = 0; bi < result.blocks.length; bi++) {
                          const b = result.blocks[bi];
                          if (b.type === 'Table' || (b.type === 'Paragraph' && parsePipeTableRows(String(b.text ?? '')))) {
                            tCount++;
                            tableNumByIdx.set(bi, tCount);
                          }
                          if (b.type === 'Figure') {
                            fCount++;
                            figureNumByIdx.set(bi, fCount);
                          }
                        }
                        // Auto-insert "Referencias" heading if the first Reference block lacks one
                        const REFS_HEADING_RE = /^(referencias|references|bibliografía|bibliography)$/i;
                        let firstRefGlobalIdx = -1;
                        for (let j = 0; j < result.blocks.length; j++) {
                          if (result.blocks[j].type === 'Reference') {
                            const prev = j > 0 ? result.blocks[j - 1] : null;
                            const prevIsRefHeading = prev && ['Heading1', 'Title'].includes(prev.type) && REFS_HEADING_RE.test((prev.text || '').trim());
                            if (!prevIsRefHeading) firstRefGlobalIdx = j;
                            break;
                          }
                        }

                        return pageBlocks.map((block, i) => {
                          const globalIdx = typeof block._globalIdx === 'number' ? block._globalIdx : result.blocks.indexOf(block);
                          const isHighlighted = highlightedBlocks.has(globalIdx);
                          const commentsInBlock = Array.isArray(block.commentIds)
                            ? comments.filter(c => block.commentIds.includes(c.id))
                            : comments.filter(c => c.blockIndices.includes(globalIdx));
                          const isCommentSelected = commentsInBlock.some(c => c.id === selectedCommentId);

                          const blockStyle: React.CSSProperties | undefined = isCommentSelected ? {
                            position: 'relative',
                            borderLeft: '3px solid rgb(245,158,11)',
                            paddingLeft: '10px',
                            marginLeft: '-13px',
                            background: 'linear-gradient(to right, rgba(245,158,11,0.08) 0%, rgba(245,158,11,0.02) 60%, transparent 100%)',
                            borderRadius: '0 4px 4px 0',
                          } : isHighlighted ? {
                            position: 'relative',
                            borderLeft: '3px solid rgb(99,102,241)',
                            paddingLeft: '10px',
                            marginLeft: '-13px',
                            background: 'linear-gradient(to right, rgba(99,102,241,0.07) 0%, rgba(99,102,241,0.02) 60%, transparent 100%)',
                            borderRadius: '0 4px 4px 0',
                          } : undefined;

                          return (
                            <div key={`blk-container-${pageIndex}-${i}`} className="relative group">
                              {commentsInBlock.length > 0 && (
                                <div className="absolute -left-12 top-2 flex flex-col gap-1 z-20">
                                  {commentsInBlock.map(c => (
                                    <button
                                      key={`mark-${c.id}`}
                                      onClick={(e) => { e.stopPropagation(); handleSelectComment(c); }}
                                      className={`w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-sm hover:scale-110 active:scale-95 ${selectedCommentId === c.id ? 'bg-amber-500 text-white animate-pulse' : 'bg-white text-neutral-400 border border-neutral-200 hover:text-amber-500 hover:border-amber-200'
                                        }`}
                                    >
                                      <MessageSquare className="w-3.5 h-3.5" />
                                    </button>
                                  ))}
                                </div>
                              )}

                              <div
                                id={`block-${globalIdx}`}
                                data-block-index={globalIdx}
                                style={blockStyle}
                              >
                                {renderBlock(block, i, tableNumByIdx.get(globalIdx), figureNumByIdx.get(globalIdx), globalIdx === firstRefGlobalIdx && !block._isContinuation, isHighlighted ? changedBlockTexts.get(globalIdx) : undefined)}
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                </div>

                {/* Gutter de Comentarios (Fuera de la hoja, estilo Word) */}
                {comments.length > 0 && <div className="w-80 shrink-0" style={{ paddingTop: '1in' }}>
                  {pageBlocks.map((block, gutterI) => {
                    const globalIdx = typeof block._globalIdx === 'number' ? block._globalIdx : result.blocks.indexOf(block);
                    const commentsInBlock = Array.isArray(block.commentIds)
                      ? comments.filter(c => block.commentIds.includes(c.id) && c.blockIndices[0] === globalIdx)
                      : comments.filter(c => c.blockIndices[0] === globalIdx);
                    const gutterH = typeof block._splitHeight === 'number'
                      ? block._splitHeight
                      : (blockHeights[globalIdx] && blockHeights[globalIdx] > 0) ? blockHeights[globalIdx] : estimateBlockHeight(block);

                    return (
                      <div
                        key={`gutter-${pageIndex}-${gutterI}`}
                        style={{ minHeight: `${gutterH}px` }}
                        className="transition-all duration-300"
                      >
                        {commentsInBlock.map(comment => (
                          <CommentCard
                            key={comment.id}
                            comment={comment}
                            isSelected={selectedCommentId === comment.id}
                            onSelect={handleSelectComment}
                            onSolve={handleSolveComment}
                            onComplete={handleCompleteComment}
                            isAutoResolved={autoResolvedIds.has(comment.id)}
                          />
                        ))}
                      </div>
                    );
                  })}
                </div>}
              </div>
            ))
          ) : (
            <div
              className="w-full max-w-204 min-h-264 bg-white shadow-[0_4px_24px_rgba(0,0,0,0.45)] border border-neutral-300 relative mb-8"
              style={{ padding: '1in' }}
            >
              <div className="flex flex-col items-center justify-center text-neutral-300 border-2 border-dashed border-neutral-100 rounded-xl py-64">
                <FileText className="w-16 h-16 mb-4 opacity-20" />
                <p className="text-lg font-medium">El lienzo está listo</p>
                <p className="text-sm opacity-60 mt-1">Sube contenido para iniciar la magia APA</p>
              </div>
            </div>
          )}
        </section>

        {/* Sidebar: Comentarios (Eliminado del sidebar fijo para pasarlo al layout de página) */}

        {/* Right Sidebar: Assistant Chat */}
        {isChatOpen && (
          <aside
            ref={chatSidebarRef}
            className={`border-l border-neutral-200 bg-white flex flex-col animate-in slide-in-from-right duration-300 shadow-xl z-20 relative transition-colors ${chatDropActive ? 'bg-blue-50' : ''}`}
            style={{ width: chatWidth, minWidth: 280, maxWidth: 900, flexShrink: 0 }}
            onDragOver={e => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer.types.includes('Files')) setChatDropActive(true); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setChatDropActive(false); }}
            onDrop={e => {
              e.preventDefault();
              e.stopPropagation();
              setChatDropActive(false);
              const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
              files.forEach(file => {
                const reader = new FileReader();
                reader.onload = ev => {
                  const result = ev.target?.result as string;
                  if (result) {
                    const [meta, data] = result.split(',');
                    const mimeType = meta.split(':')[1].split(';')[0];
                    setChatImageAttachment(prev => [...prev, { name: file.name, data, mimeType }]);
                  }
                };
                reader.readAsDataURL(file);
              });
            }}
          >
            {/* Drop overlay */}
            {chatDropActive && (
              <div className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none rounded-sm border-2 border-dashed border-blue-400 bg-blue-50/70">
                <p className="text-blue-600 font-semibold text-sm">Soltar imagen</p>
              </div>
            )}
            {/* Drag handle */}
            <div
              className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-400 transition-colors z-30 group"
              onMouseDown={e => {
                e.preventDefault();
                chatDragRef.current = { startX: e.clientX, startWidth: chatWidth };
                const onMove = (ev: MouseEvent) => {
                  if (!chatDragRef.current) return;
                  const delta = chatDragRef.current.startX - ev.clientX;
                  const next = Math.min(900, Math.max(280, chatDragRef.current.startWidth + delta));
                  // Actualizar DOM directamente para evitar re-renders de React durante el drag
                  if (chatSidebarRef.current) {
                    chatSidebarRef.current.style.width = `${next}px`;
                  }
                  chatDragRef.current.lastWidth = next;
                };
                const onUp = () => {
                  // Sincronizar estado React solo al soltar
                  if (chatDragRef.current?.lastWidth !== undefined) {
                    setChatWidth(chatDragRef.current.lastWidth);
                  }
                  chatDragRef.current = null;
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              }}
            />
            {/* Header con pestañas */}
            <div className="border-b border-neutral-200 bg-neutral-50">
              <div className="px-4 pt-3 pb-0 flex items-center justify-between">
                <div className="flex gap-1">
                  <button
                    onClick={() => setChatView('chat')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-t-lg border-b-2 transition-all ${chatView === 'chat'
                      ? 'border-blue-500 text-blue-600 bg-white'
                      : 'border-transparent text-neutral-400 hover:text-neutral-600'
                      }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Chat
                  </button>
                  <button
                    onClick={() => setChatView('history')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-t-lg border-b-2 transition-all ${chatView === 'history'
                      ? 'border-amber-400 text-amber-600 bg-white'
                      : 'border-transparent text-neutral-400 hover:text-neutral-600'
                      }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    Historial
                    {sessions.length > 0 && (
                      <span className="bg-amber-100 text-amber-600 text-[9px] font-bold px-1.5 py-0.5 rounded-full">{sessions.length}</span>
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-1 pb-1">
                  <button onClick={() => setIsChatOpen(false)} className="text-neutral-400 hover:text-neutral-600 p-1">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>


            {/* Sidebar: Chat Asistente */}
            {chatView === 'chat' && (
              <>
                <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-neutral-50/30">
                  {chatThread.length === 0 && (
                    <div className="text-center py-8 px-4">
                      <div className="bg-blue-50 w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Bot className="w-6 h-6 text-blue-600" />
                      </div>
                      <h4 className="font-bold text-neutral-800 mb-1">¡Hola!</h4>
                      <p className="text-xs text-neutral-500 leading-relaxed mb-4">
                        Puedo crear, editar o mejorar tu documento APA 7.
                      </p>
                      <div className="flex flex-col gap-2">
                        {[
                          'Agrega una sección de Metodología',
                          'Añade un Abstract al inicio',
                          'Crea un documento sobre cambio climático',
                          'Convierte los párrafos en lista',
                          'Mejora el tono académico',
                        ].map(s => (
                          <button
                            key={s}
                            onClick={() => chatInputAreaRef.current?.setValue(s)}
                            className="text-left text-xs bg-white border border-neutral-200 rounded-xl px-3 py-2 hover:border-blue-400 hover:bg-blue-50 transition-all text-neutral-700"
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {chatThread.map((msg, i) => {
                    // Skip the invisible checkpoint sentinel message
                    if (msg.content === '__checkpoint__') return null;
                    // Checkpoint: find the nearest checkpoint BEFORE this user message
                    const prevCheckpoint = msg.role === 'user'
                      ? (() => {
                        // walk backwards to find the most recent __checkpoint__ message before index i
                        for (let j = i - 1; j >= 0; j--) {
                          if (chatThread[j].checkpoint) return chatThread[j].checkpoint ?? null;
                          if (chatThread[j].role === 'user') break; // stop at previous user msg
                        }
                        return null;
                      })()
                      : null;
                    return (<div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} items-end gap-1`}>
                      {msg.role === 'user' && prevCheckpoint && (
                        <button
                          onClick={() => setRestoreDialog({ id: prevCheckpoint.id, label: prevCheckpoint.label, pendingInput: typeof msg.content === 'string' ? msg.content : '', pendingImages: msg.images ?? [] })}
                          className="shrink-0 w-6 h-6 rounded-full bg-neutral-100 border border-neutral-200 flex items-center justify-center hover:bg-neutral-200 transition-colors mb-0.5"
                          title="Restaurar a este punto"
                        >
                          <Undo2 className="w-3 h-3 text-neutral-500" />
                        </button>
                      )}
                      <div className={`max-w-[90%] p-3 rounded-2xl text-sm shadow-sm ${msg.role === 'user'
                        ? 'bg-blue-600 text-white rounded-br-none'
                        : 'bg-white border border-neutral-200 text-neutral-800 rounded-bl-none'
                        }`}>
                        <div className="flex items-center space-x-2 mb-1 opacity-70">
                          {msg.role === 'user' ? <User className="w-3 h-3" /> : <Bot className="w-3 h-3" />}
                          <span className="text-[9px] uppercase font-bold tracking-widest">
                            {msg.role === 'user' ? 'Tú' : 'IA'}
                          </span>
                        </div>
                        {(msg.reasoningSteps && msg.reasoningSteps.length > 0 || msg.thoughts && msg.thoughts.length > 0) && (() => {
                          const isOpen = expandedThoughts.has(i);
                          const steps: ReasoningStep[] = msg.reasoningSteps ?? [];
                          // El mensaje terminó si ya tiene contenido final (no es placeholder de carga)
                          const msgFinished = typeof msg.content === 'string' && msg.content !== '' &&
                            msg.content !== '__thinking__' && msg.content !== '__searching__' &&
                            msg.content !== '__checkpoint__';
                          // Si el mensaje terminó, ningún paso sigue "corriendo" aunque no se haya marcado
                          const { counts, activeStep, headerLabel, totalCount } = getProcessSummary(steps, msgFinished, msg.taskPlan);
                          const hasRunning = counts.running > 0;
                          const hasPending = counts.pending > 0;
                          const hasFailures = counts.failed > 0;
                          const processTone = hasFailures
                            ? 'text-amber-700'
                            : hasRunning
                              ? 'text-blue-600'
                              : hasPending
                                ? 'text-sky-600'
                                : 'text-neutral-600';

                          const sortedSteps = [...steps].sort((a, b) => {
                            const order: Record<DisplayStepState, number> = {
                              running: 0,
                              pending: 1,
                              failed: 2,
                              completed: 3,
                            };
                            const stateDiff = order[getDisplayStepState(a, msgFinished)] - order[getDisplayStepState(b, msgFinished)];
                            if (stateDiff !== 0) return stateDiff;
                            return a.stepIndex - b.stepIndex;
                          });
                          return (
                            <div className="mb-2 rounded-lg border border-neutral-200 text-xs overflow-hidden font-mono">
                              {/* ── Cabecera colapsable ── */}
                              <button
                                onClick={() => setExpandedThoughts(prev => {
                                  const next = new Set(prev);
                                  if (next.has(i)) next.delete(i); else next.add(i);
                                  return next;
                                })}
                                className="w-full cursor-pointer select-none px-3 py-1.5 font-medium text-neutral-500 flex items-center justify-between gap-1.5 hover:bg-neutral-100 transition-colors bg-neutral-50"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {hasFailures ? (
                                    <span className="shrink-0 text-amber-500 text-[11px]">!</span>
                                  ) : hasRunning ? (
                                    <span className="shrink-0 inline-block w-3 h-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
                                  ) : hasPending ? (
                                    <span className="shrink-0 text-sky-500 text-[11px]">○</span>
                                  ) : (
                                    <span className="shrink-0 text-emerald-500 text-[11px]">✓</span>
                                  )}
                                  <div className="min-w-0">
                                    <div className={`truncate ${processTone}`}>{headerLabel}</div>
                                    {(activeStep?.detail || totalCount > 0 || (msg.taskPlan?.steps?.length ?? 0) > 0) && (
                                      <div className="truncate text-[10px] text-neutral-400">
                                        {activeStep?.detail
                                          ? activeStep.detail
                                          : totalCount > 0
                                            ? `${counts.completed} completado${counts.completed !== 1 ? 's' : ''} · ${counts.pending} pendiente${counts.pending !== 1 ? 's' : ''}${counts.failed > 0 ? ` · ${counts.failed} con alerta` : ''}`
                                            : `${msg.taskPlan?.steps?.length ?? 0} paso${(msg.taskPlan?.steps?.length ?? 0) !== 1 ? 's' : ''} planificado${(msg.taskPlan?.steps?.length ?? 0) !== 1 ? 's' : ''}`}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <span className={`shrink-0 transition-transform duration-200 text-neutral-400 text-[10px] ${isOpen ? 'rotate-180' : ''}`}>▼</span>
                              </button>

                              {isOpen && (
                                <div className="px-2.5 pb-2.5 pt-2 border-t border-neutral-100 space-y-0.5">
                                  {msg.taskPlan && (
                                    <div className="mb-2 rounded-md border border-neutral-100 bg-neutral-50 px-2 py-1.5">
                                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-500">
                                        <span className="font-semibold uppercase tracking-wide text-neutral-400">Plan</span>
                                        <span>{msg.taskPlan.steps.length} paso{msg.taskPlan.steps.length !== 1 ? 's' : ''}</span>
                                        <span>·</span>
                                        <span>{msg.taskPlan.estimatedLoops === 1 ? '1 iteración estimada' : `${msg.taskPlan.estimatedLoops} iteraciones estimadas`}</span>
                                        {msg.taskPlan.selectedSkills.length > 0 && (
                                          <>
                                            <span>·</span>
                                            <span>{msg.taskPlan.selectedSkills.length} habilidad{msg.taskPlan.selectedSkills.length !== 1 ? 'es' : ''}</span>
                                          </>
                                        )}
                                      </div>
                                      {msg.taskPlan.steps.length > 0 && (
                                        <div className="mt-1 flex flex-wrap gap-1">
                                          {msg.taskPlan.steps.slice(0, 6).map((planStep, planIdx) => (
                                            <span key={planIdx} className="rounded bg-white px-1.5 py-0.5 text-[10px] text-neutral-500 border border-neutral-200">
                                              {planStep}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {/* ── Lista de pasos estilo TaskListV2 de Claude Code ── */}
                                  {sortedSteps.map((step: ReasoningStep, idx: number) => {
                                    // Si el mensaje ya terminó, todos los pasos se consideran completados
                                    const displayState = getDisplayStepState(step, msgFinished);
                                    const isDone = displayState === 'completed';
                                    const isRunning = displayState === 'running';
                                    const isPending = displayState === 'pending';
                                    const isError = displayState === 'failed';
                                    const isPartial = step.outcome === 'partial';

                                    // Icono de estado (igual que Claude Code TaskListV2)
                                    // ✓ completado, ▪ en progreso (spinner), ▫ pendiente
                                    const statusIcon = isDone
                                      ? isError ? '✗' : isPartial ? '⚠' : '✓'
                                      : isRunning ? null  // spinner SVG abajo
                                      : '▫';

                                    // Color del icono
                                    const iconColor = isError
                                      ? 'text-red-500'
                                      : isDone
                                        ? isPartial ? 'text-amber-500' : 'text-emerald-500'
                                        : isRunning ? 'text-blue-400'
                                        : 'text-sky-400';

                                    // Estilo del label
                                    const labelStyle = isError
                                      ? 'text-red-700'
                                      : isDone
                                        ? 'text-neutral-400 line-through decoration-neutral-300'
                                        : isRunning
                                          ? 'text-neutral-800 font-semibold'
                                          : 'text-neutral-500';

                                    // Etiqueta de fase (solo para pasos no-execute)
                                    const phaseTag: Record<string, string> = {
                                      plan: 'planificar',
                                      skill_route: 'habilidad',
                                      verify: 'verificar',
                                      reflect: 'revisar',
                                    };
                                    const tag = phaseTag[step.phase];

                                    return (
                                      <div key={idx} className={`flex items-start gap-2 py-0.5 px-1 rounded transition-colors ${isRunning ? 'bg-blue-50/60' : isPending ? 'bg-sky-50/40' : ''}`}>
                                        {/* Icono de estado */}
                                        <span className={`shrink-0 w-3.5 text-center mt-[1px] ${iconColor}`}>
                                          {isRunning ? (
                                            <span className="inline-block w-3 h-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
                                          ) : (
                                            <span className="text-[11px] leading-none">{statusIcon}</span>
                                          )}
                                        </span>

                                        {/* Contenido */}
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            {/* Label principal — siempre se muestra */}
                                            <span className={`text-[11px] leading-snug ${labelStyle}`}>
                                              {step.label}
                                            </span>
                                            {/* Detalle del argumento: visible siempre que exista, distinto del label */}
                                            {step.detail && step.detail !== step.label && (
                                              <span className={`text-[10px] font-mono rounded px-1 py-0 ${
                                                isError
                                                  ? 'text-red-700 bg-red-50'
                                                  : isRunning
                                                    ? 'text-blue-700 bg-blue-100'
                                                    : isDone
                                                      ? 'text-neutral-500 bg-neutral-100'
                                                      : 'text-sky-700 bg-sky-50'
                                              }`}>
                                                {step.detail}
                                              </span>
                                            )}
                                            {/* Badge de fase para non-execute */}
                                            {tag && (
                                              <span className="shrink-0 text-[9px] font-semibold uppercase tracking-wide text-neutral-400 bg-neutral-100 rounded px-1 py-0">
                                                {tag}
                                              </span>
                                            )}
                                            {/* Confidence badge */}
                                            {step.confidence !== undefined && (
                                              <span className="shrink-0 inline-block rounded-full bg-blue-100 px-1.5 py-0 text-[9px] text-blue-700 font-semibold">
                                                {Math.round(step.confidence * 100)}%
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    );
                                  })}

                                  {/* ── Resultado de verificación ── */}
                                  {msg.verificationResult && !msg.verificationResult.passed && (
                                    <div className="mt-1.5 rounded px-2 py-1.5 bg-amber-50 text-amber-700 border border-amber-100">
                                      <p className="font-semibold text-[10px] uppercase tracking-wide mb-0.5">⚠ Advertencias</p>
                                      {msg.verificationResult.checks.filter((c: VerificationCheck) => c.result !== 'ok').map((c: VerificationCheck, ci: number) => (
                                        <p key={ci} className="mt-0.5 opacity-90 text-[11px]">{c.name}: {c.detail}</p>
                                      ))}
                                    </div>
                                  )}

                                  {/* ── Pensamiento en streaming (∴ Thinking... estilo Claude Code) ── */}
                                  {msg.thinkingStream !== undefined && (
                                    <div className="pt-1.5 border-t border-neutral-100 mt-1.5">
                                      <div className="flex items-start gap-1.5 text-[11px] italic text-neutral-400">
                                        <span className="shrink-0 font-semibold not-italic text-neutral-400">∴</span>
                                        <div className="min-w-0">
                                          <span>Analizando</span>
                                          <span className="animate-pulse">…</span>
                                          {msg.thinkingStream && (
                                            <p className="mt-1 text-[10px] leading-relaxed text-neutral-400 font-mono whitespace-pre-wrap line-clamp-4 not-italic">
                                              {msg.thinkingStream}
                                            </p>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  )}

                                  {/* ── Pensamientos completados — colapsables (∴ estilo Claude Code) ── */}
                                  {msg.thoughts && msg.thoughts.length > 0 && (
                                    <details className="pt-1.5 border-t border-neutral-100 mt-1.5 group">
                                      <summary className="flex items-center gap-1.5 text-[11px] italic text-neutral-400 cursor-pointer select-none list-none hover:text-neutral-500 transition-colors">
                                        <span className="shrink-0 font-semibold not-italic">∴</span>
                                        <span>Detalle del análisis · {msg.thoughts.reduce((s, t) => s + t.length, 0).toLocaleString()} caracteres</span>
                                        <span className="ml-auto text-[9px] not-italic group-open:rotate-180 transition-transform">▼</span>
                                      </summary>
                                      <div className="mt-1.5 pl-4 border-l-2 border-neutral-100">
                                        {msg.thoughts.map((t: string, tidx: number) => (
                                          <p key={tidx} className="text-[10px] leading-relaxed text-neutral-400 font-mono whitespace-pre-wrap mt-1">
                                            {t}
                                          </p>
                                        ))}
                                      </div>
                                    </details>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        {msg.content === '__checkpoint__' ? null : msg.content === '__thinking__' ? (
                          <div className="leading-relaxed flex flex-col gap-1 text-xs">
                            <span className="flex items-center gap-1.5">
                              <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full shrink-0" />
                              Analizando...
                            </span>
                            {msg.thoughts && msg.thoughts.length > 0 && (
                              <p className="text-neutral-400 text-[11px] leading-snug mt-0.5 line-clamp-3">
                                💭 {msg.thoughts[msg.thoughts.length - 1]}
                              </p>
                            )}
                          </div>
                        ) : msg.content === '__searching__' ? (
                          <p className="leading-relaxed flex items-center gap-1.5 text-xs">
                            <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
                            Buscando en internet...
                          </p>
                        ) : msg.content === '__verifying__' ? (
                          <p className="leading-relaxed flex items-center gap-1.5 text-xs">
                            <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
                            Verificando links...
                          </p>
                        ) : msg.content === '__generating_chart__' ? (
                          <p className="leading-relaxed flex items-center gap-1.5 text-xs">
                            <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
                            Generando gráfica con Python/matplotlib…
                          </p>
                        ) : msg.role === 'user' ? (
                          <div className="leading-relaxed break-words min-w-0">
                            {msg.images && msg.images.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 mb-2">
                                {msg.images.map((img, idx) => (
                                  <Image
                                    key={idx}
                                    src={`data:${img.mimeType};base64,${img.data}`}
                                    alt={img.name}
                                    title={img.name}
                                    width={80}
                                    height={80}
                                    unoptimized
                                    className="h-20 w-20 object-cover rounded-lg border border-blue-400/40"
                                  />
                                ))}
                              </div>
                            )}
                            {msg.content && <p className="whitespace-pre-wrap">{msg.content}</p>}
                            {msg.selectionPreview && (
                              <details className="mt-2 rounded-lg border border-blue-400/40 bg-blue-700/20 text-xs open:bg-blue-700/10">
                                <summary className="cursor-pointer select-none px-2.5 py-1.5 font-semibold text-blue-100 list-none flex items-center gap-1.5">
                                  <span>📌</span>
                                  <span>Selección del canvas</span>
                                  <span className="ml-auto opacity-60 text-[10px]">▾</span>
                                </summary>
                                <p className="px-2.5 pb-2.5 pt-1 border-t border-blue-400/30 text-blue-100/90 leading-relaxed whitespace-pre-wrap">
                                  {msg.selectionPreview}
                                </p>
                              </details>
                            )}
                          </div>
                        ) : (
                          <div className="leading-relaxed break-words min-w-0">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{children}</a>,
                                p: ({ children }) => <p className="mb-1.5 last:mb-0 leading-relaxed break-words">{children}</p>,
                                strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                                em: ({ children }) => <em className="italic">{children}</em>,
                                ul: ({ children }) => <ul className="list-disc pl-4 mb-1.5 space-y-0.5">{children}</ul>,
                                ol: ({ children }) => <ol className="list-decimal pl-4 mb-1.5 space-y-0.5">{children}</ol>,
                                li: ({ children }) => <li className="leading-relaxed break-words">{children}</li>,
                                code: ({ children }) => <code className="bg-neutral-100 text-neutral-700 text-[11px] px-1 py-0.5 rounded font-mono">{children}</code>,
                                blockquote: ({ children }) => <blockquote className="border-l-2 border-neutral-300 pl-2 italic opacity-75 my-1">{children}</blockquote>,
                                h1: ({ children }) => <p className="font-bold text-sm mb-1">{children}</p>,
                                h2: ({ children }) => <p className="font-bold text-sm mb-1">{children}</p>,
                                h3: ({ children }) => <p className="font-semibold text-sm mb-1">{children}</p>,
                              }}
                            >
                              {msg.content}
                            </ReactMarkdown>
                          </div>
                        )}
                      </div>
                    </div>
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>

                <div className="px-4 pt-3 pb-0 flex gap-2 border-t border-neutral-100 bg-white">
                  <button
                    onClick={() => createNewSession(false)}
                    className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-neutral-100 text-neutral-600 px-3 py-1.5 rounded-lg hover:bg-blue-50 hover:text-blue-600 font-semibold transition-all border border-neutral-200"
                  >
                    <PlusCircle className="w-3 h-3" />
                    Nuevo lienzo
                  </button>
                  <button
                    onClick={() => createNewSession(true)}
                    className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-neutral-100 text-neutral-600 px-3 py-1.5 rounded-lg hover:bg-neutral-200 font-semibold transition-all border border-neutral-200"
                  >
                    <FilePlus className="w-3 h-3" />
                    Mismo doc
                  </button>
                </div>

                {/* Chip de selección del canvas */}
                {canvasSelection && (
                  <div className="mx-4 mb-1 flex items-center gap-2 bg-violet-50 border border-violet-200 rounded-lg px-3 py-1.5 text-xs">
                    <span className="text-violet-600 shrink-0">📌</span>
                    <span className="text-violet-700 font-medium flex-1 min-w-0 truncate">
                      &ldquo;{canvasSelection.selectedText.length > 80 ? canvasSelection.selectedText.slice(0, 80) + '…' : canvasSelection.selectedText}&rdquo;
                    </span>
                    <button
                      type="button"
                      onClick={() => { setCanvasSelection(null); window.getSelection()?.removeAllRanges(); }}
                      className="flex-shrink-0 text-violet-400 hover:text-violet-600"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
                <form onSubmit={(e) => e.preventDefault()} className="p-4 pt-2 border-t-0 bg-white">
                  {/* Chip de adjunto PDF */}
                  {chatAttachment && (
                    <div className="flex items-center gap-2 mb-2 px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-700 font-medium">
                      <Paperclip className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate flex-1">{chatAttachment.name}</span>
                      <button type="button" onClick={() => setChatAttachment(null)} className="shrink-0 hover:text-blue-900">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {/* Miniaturas de imágenes adjuntas */}
                  {chatImageAttachment.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {chatImageAttachment.map((img, i) => (
                        <div key={i} className="relative group">
                          <Image
                            src={`data:${img.mimeType};base64,${img.data}`}
                            alt={img.name}
                            title={img.name}
                            width={64}
                            height={64}
                            unoptimized
                            className="h-16 w-16 object-cover rounded-lg border border-blue-200"
                          />
                          <button
                            type="button"
                            onClick={() => setChatImageAttachment(prev => prev.filter((_, j) => j !== i))}
                            className="absolute -top-1.5 -right-1.5 bg-white border border-neutral-200 rounded-full p-0.5 shadow-sm opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-50"
                          >
                            <X className="w-3 h-3 text-neutral-500 hover:text-red-500" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="relative flex items-center gap-1">
                    <input
                      ref={chatPdfRef}
                      type="file"
                      accept=".pdf,application/pdf"
                      className="hidden"
                      onChange={handleChatPdfChange}
                    />
                    <input
                      ref={chatImageRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={handleChatImageChange}
                    />
                    {/* Botón + con menú de adjuntos */}
                    <div ref={attachMenuRef} className="relative shrink-0">
                      <button
                        type="button"
                        title="Adjuntar archivo o imagen"
                        disabled={isChatting}
                        onClick={() => setAttachMenuOpen(prev => !prev)}
                        className="p-2 text-neutral-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all disabled:opacity-30"
                      >
                        {isLoadingAttachment ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                      </button>
                      {attachMenuOpen && (
                        <div
                          className="absolute bottom-full left-0 mb-1 w-44 bg-white border border-neutral-200 rounded-xl shadow-lg overflow-hidden z-50"
                          onMouseLeave={() => setAttachMenuOpen(false)}
                        >
                          <button
                            type="button"
                            disabled={isLoadingAttachment}
                            onClick={() => { setAttachMenuOpen(false); chatPdfRef.current?.click(); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <Paperclip className="w-4 h-4 shrink-0" />
                            Archivo / PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => { setAttachMenuOpen(false); chatImageRef.current?.click(); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <ImagePlus className="w-4 h-4 shrink-0" />
                            Imagen
                          </button>
                        </div>
                      )}
                    </div>
                    <ChatInputArea
                      ref={chatInputAreaRef}
                      onSubmit={stableOnSubmit}
                      onPaste={stableOnPaste}
                      onValueChange={stableOnValueChange}
                      isChatting={isChatting}
                      placeholder={result?.blocks ? 'Edita, agrega o pregunta...' : 'Describe el documento a crear...'}
                      hasAttachment={Boolean(chatAttachment || chatImageAttachment.length)}
                      onStop={() => abortControllerRef.current?.abort()}
                    />
                  </div>
                </form>
              </>
            )}

            {/* Vista: Historial */}
            {chatView === 'history' && (
              <div className="flex flex-col flex-1 overflow-hidden">
                {/* Lista de sesiones */}
                <div className="flex-1 overflow-y-auto">
                  {sessions.length === 0 ? (
                    <div className="text-center py-14 text-neutral-400 text-xs flex flex-col items-center gap-2">
                      <History className="w-9 h-9 opacity-25" />
                      <p className="font-semibold">Sin historial aún</p>
                      <p className="opacity-70 leading-relaxed px-6">Los chats se guardan<br />automáticamente</p>
                    </div>
                  ) : (() => {
                    // Agrupar por docTitle
                    const groups = new Map<string, ChatSession[]>();
                    for (const s of sessions) {
                      const key = s.docTitle ?? 'Sin documento';
                      if (!groups.has(key)) groups.set(key, []);
                      groups.get(key)!.push(s);
                    }
                    const sortedGroups = [...groups.entries()].sort((a, b) =>
                      Math.max(...b[1].map(s => s.lastMessageAt ?? s.createdAt)) - Math.max(...a[1].map(s => s.lastMessageAt ?? s.createdAt))
                    );
                    return sortedGroups.map(([docTitle, groupSessions]) => {
                      const isExpanded = !collapsedGroups.has(docTitle);
                      const hasActive = groupSessions.some(s => s.id === currentSessionId);
                      // Favoritos primero, luego por fecha
                      const sortedSessions = [...groupSessions].sort((a, b) => {
                        if (a.favorite && !b.favorite) return -1;
                        if (!a.favorite && b.favorite) return 1;
                        return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
                      });
                      return (
                        <div key={docTitle}>
                          {/* Cabecera del grupo */}
                          <button
                            onClick={() => setCollapsedGroups(prev => {
                              const next = new Set(prev);
                              if (next.has(docTitle)) next.delete(docTitle); else next.add(docTitle);
                              return next;
                            })}
                            className={`w-full flex items-center gap-2 px-3 py-2 text-left border-b border-neutral-100 bg-neutral-50 hover:bg-neutral-100 transition-all ${hasActive ? 'text-amber-600' : 'text-neutral-500'
                              }`}
                          >
                            <ChevronDown className={`w-3 h-3 shrink-0 transition-transform duration-200 ${isExpanded ? '' : '-rotate-90'}`} />
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                            <span className="text-xs font-semibold truncate flex-1">{docTitle}</span>
                            <span className="text-[10px] text-neutral-400 shrink-0 bg-neutral-200 rounded-full px-1.5 py-px">{groupSessions.length}</span>
                          </button>
                          {/* Sesiones del grupo */}
                          {isExpanded && sortedSessions.map(session => (
                            <div
                              key={session.id}
                              onClick={() => restoreSession(session)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => e.key === 'Enter' && restoreSession(session)}
                              className={`w-full text-left pl-8 pr-3 py-2.5 border-b border-neutral-100 hover:bg-amber-50 transition-all group flex items-start justify-between cursor-pointer ${session.id === currentSessionId ? 'bg-amber-50 border-l-[3px] border-l-amber-400' : ''
                                }`}
                            >
                              <div className="flex-1 min-w-0 pr-1">
                                <p className="text-xs font-medium text-neutral-800 truncate">{session.title}</p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-[10px] text-neutral-400">
                                    {new Date(session.lastMessageAt ?? session.createdAt).toLocaleDateString('es', { day: '2-digit', month: 'short' })}
                                    {' · '}
                                    {new Date(session.lastMessageAt ?? session.createdAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                  {((session as any).messageCount ?? session.chatThread?.length ?? 0) > 0 && (
                                    <span className="text-[10px] text-neutral-400">{Math.floor(((session as any).messageCount ?? session.chatThread?.length ?? 0) / 2)} intercambios</span>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0 mt-0.5">
                                <button
                                  onClick={(e) => toggleFavorite(session.id, e)}
                                  className={`transition-all ${session.favorite ? 'text-amber-400 opacity-100' : 'opacity-0 group-hover:opacity-100 text-neutral-300 hover:text-amber-400'}`}
                                  title={session.favorite ? 'Quitar de favoritos' : 'Marcar como favorito'}
                                >
                                  <Star className="w-3.5 h-3.5" fill={session.favorite ? 'currentColor' : 'none'} />
                                </button>
                                <button
                                  onClick={(e) => deleteSession(session.id, e)}
                                  className="opacity-0 group-hover:opacity-100 text-neutral-300 hover:text-red-500 transition-all"
                                  title="Eliminar sesión"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}
          </aside>
        )}
      </main>

      {/* Modal: elección de modo al subir un .docx con bloques embebidos */}
      {showUploadModeDialog && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center">
          <div className="bg-white rounded-xl shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="font-semibold text-gray-800 mb-2">¿Cómo quieres cargar el documento?</h3>
            <p className="text-sm text-gray-500 mb-4">
              Este archivo contiene bloques de formato APA guardados previamente. Puedes restaurarlos o cargarlo como texto plano.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => handleUploadModeChoice('embedded')}
                className="w-full py-2 px-4 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
              >
                Cargar con bloques (formato original)
              </button>
              <button
                onClick={() => handleUploadModeChoice('plain')}
                className="w-full py-2 px-4 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Cargar como texto plano
              </button>
              <button
                onClick={() => { setShowUploadModeDialog(false); setUploadPendingFile(null); }}
                className="text-xs text-gray-400 hover:text-gray-600 mt-1 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
