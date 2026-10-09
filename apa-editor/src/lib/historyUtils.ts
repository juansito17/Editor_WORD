/**
 * historyUtils.ts
 * Manejo de historial de conversación: limitación por turnos, estimación de
 * tokens y resumación automática del historial antiguo.
 *
 * Inspirado en el enfoque de openclaw (limitHistoryTurns + compaction).
 */

import { warn } from './logger';

export type HistoryMessage = { role: string; content: string; attachments?: import('./media/types').MediaAttachment[]; images?: { name?: string; data: string; mimeType: string }[] };

/** Caracteres estimados por token (heurística estándar para modelos LLM). */
const CHARS_PER_TOKEN = 4;


// ── Estimación de tokens ──────────────────────────────────────────────────────

/** Estima la cantidad de tokens de un string. */
export function estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Estima el total de tokens de un array de mensajes. */
export function estimateHistoryTokens(messages: HistoryMessage[]): number {
    return messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
}

// ── Límite por turnos de usuario ──────────────────────────────────────────────

/**
 * Recorta el historial conservando los últimos `maxTurns` turnos de usuario
 * (y sus respuestas asociadas del asistente).
 *
 * A diferencia de un simple `.slice(-N)`, este enfoque cuenta turnos completos
 * (pregunta + respuesta) en lugar de mensajes individuales.
 */
export function limitHistoryTurns(
    messages: HistoryMessage[],
    maxTurns: number,
): HistoryMessage[] {
    if (!maxTurns || maxTurns <= 0 || messages.length === 0) return messages;

    // Preservar el primer par usuario-asistente (establece el contexto inicial de la sesión)
    // Inspirado en Cline's ContextManager que siempre mantiene rangeStartIndex=2
    let firstPair: HistoryMessage[] = [];
    if (messages.length >= 2 && messages[0].role === 'user' && messages[1].role === 'assistant') {
        firstPair = messages.slice(0, 2);
    }

    // Contar turnos desde el final para determinar el punto de corte
    let userCount = 0;
    let sliceStart = 0; // si no se supera maxTurns, mantener todo
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
            userCount++;
            if (userCount > maxTurns) {
                sliceStart = i + 1;
                break;
            }
        }
    }

    const recent = messages.slice(sliceStart);

    // Si no hubo corte o el corte incluye el primer par, devolver directamente
    const omitted = messages.slice(firstPair.length, sliceStart).filter(message => message.attachments?.length || message.images?.length);
    if (sliceStart <= 2 || firstPair.length === 0) return [...messages.slice(0, sliceStart).filter(message => message.attachments?.length || message.images?.length), ...recent];

    // Combinar: primer par + recent (el primer par ya no está en recent)
    return [...firstPair, ...omitted, ...recent];
}

// ── Resumación del historial antiguo ─────────────────────────────────────────

const SUMMARY_SYSTEM_PROMPT = `Eres un asistente especializado en resumir conversaciones académicas.
Tu tarea es crear un resumen conciso pero completo de la conversación dada.

DEBES PRESERVAR:
- Tareas activas y su estado actual (en progreso, pendiente, bloqueada)
- El último pedido del usuario y qué se estaba haciendo al respecto
- Decisiones tomadas y su justificación
- Pendientes, preguntas abiertas y restricciones
- Cambios aplicados al documento (qué secciones se editaron, qué se corrigió)
- Compromisos o seguimientos prometidos

Responde ÚNICAMENTE con el resumen, escrito en el idioma predominante de la conversación, sin introducción ni meta-comentarios.`;

/**
 * Genera un resumen del historial antiguo usando el modelo disponible.
 *
 * @param messages - Mensajes a resumir
 * @param callModel - Función que llama al modelo y devuelve el texto completo
 * @returns Texto del resumen
 */
export async function summarizeHistory(
    messages: HistoryMessage[],
    callModel: (systemPrompt: string, prompt: string) => Promise<string>,
): Promise<string> {
    if (messages.length === 0) return '';

    const conversationText = messages
        .map(m => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content.trim()}`)
        .join('\n\n');

    const prompt = `Resume la siguiente conversación:\n\n${conversationText}`;

    return callModel(SUMMARY_SYSTEM_PROMPT, prompt);
}

// ── Pipeline principal ────────────────────────────────────────────────────────

/**
 * Prepara el historial para enviarlo al modelo:
 * 1. Limita por turnos de usuario (`maxTurns`)
 * 2. Si los tokens superan `tokenBudget`, divide el historial:
 *    - La mitad más antigua se resume con `callModel`
 *    - La mitad más reciente se conserva íntegra
 *    - Si la resumación falla, descarta la mitad antigua silenciosamente
 *
 * @param fullHistory - Historial completo desde el frontend
 * @param maxTurns - Máximo de turnos de usuario a considerar
 * @param tokenBudget - Presupuesto de tokens; si se supera, se activa la resumación
 * @param callModel - Callback que llama al modelo para resumir (puede ser undefined para deshabilitar)
 */
export async function prepareHistory(
    fullHistory: HistoryMessage[],
    maxTurns: number,
    tokenBudget: number,
    callModel?: (systemPrompt: string, prompt: string) => Promise<string>,
): Promise<{ messages: HistoryMessage[]; hasSummary: boolean }> {
    // Paso 1: limitar por turnos
    const limited = limitHistoryTurns(fullHistory, maxTurns);

    // Paso 2: verificar presupuesto de tokens
    const tokens = estimateHistoryTokens(limited);
    if (tokens <= tokenBudget || !callModel) {
        return { messages: limited, hasSummary: false };
    }

    // Paso 3: dividir — resumir la primera mitad, conservar la segunda
    const splitAt = Math.floor(limited.length / 2);
    const toSummarize = limited.slice(0, splitAt);
    const toKeep = limited.slice(splitAt);

    try {
        const summary = await summarizeHistory(toSummarize, callModel);
        const summaryMessage: HistoryMessage = {
            role: toSummarize.some(message => message.attachments?.length || message.images?.length) ? 'user' : 'assistant',
            content: `[Resumen de conversación previa]\n${summary}`,
            attachments: toSummarize.flatMap(message => message.attachments ?? []),
            images: toSummarize.flatMap(message => message.images ?? []),
        };
        return {
            messages: [summaryMessage, ...toKeep],
            hasSummary: true,
        };
    } catch (err) {
        warn('[historyUtils] summarizeHistory falló, conservando el historial:', err);
        return { messages: limited, hasSummary: false };
    }
}
