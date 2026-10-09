import type { ToolCall, ToolDeclaration } from './plannerToolDeclarations';
import { normalizeMemoryCategory } from '@/lib/userMemory';

/**
 * Tools whose effect is not on the blocks but on the chat session: review
 * comments and remembered preferences. In the one-shot contract they were
 * fields of the final JSON (new_comments, edited_comments,
 * resolved_comment_ids, memory_set); in the agent loop the model calls them
 * and the outputs are delivered with the final response.
 */

export interface AgentSessionOutputs {
    newComments: Array<{ text: string; blockIndices: number[]; selection: string }>;
    editedComments: Array<{ id: string; text: string }>;
    resolvedCommentIds: string[];
    memory: Array<{ key: string; value: string; category?: string }>;
}

export function createAgentSessionOutputs(): AgentSessionOutputs {
    return { newComments: [], editedComments: [], resolvedCommentIds: [], memory: [] };
}

/** A review comment still pending in the editor, as sent by the client. */
export interface PendingComment {
    id: string;
    text: string;
    blockIndices: number[];
    selection: string;
    author?: string;
}

/** Keeps only well-formed pending comments from the request body. */
export function normalizePendingComments(value: unknown): PendingComment[] {
    if (!Array.isArray(value)) return [];
    return value
        .map(item => (item && typeof item === 'object' ? item as Record<string, unknown> : null))
        .filter((item): item is Record<string, unknown> => Boolean(item))
        .filter(item => item.status === undefined || item.status === 'pending')
        .map(item => ({
            id: asText(item.id),
            text: asText(item.text),
            blockIndices: asArray(item.blockIndices).map(Number).filter(Number.isInteger),
            selection: asText(item.selection),
            ...(asText(item.author) ? { author: asText(item.author) } : {}),
        }))
        .filter(comment => comment.id && comment.text);
}

const AGENT_SESSION_TOOLS: ToolDeclaration[] = [
    {
        name: 'add_comments',
        description: 'Agrega comentarios de revisión sobre bloques del documento sin modificar su texto. Úsala cuando el usuario pida comentar, anotar o marcar partes para revisión.',
        parameters: {
            type: 'object',
            properties: {
                comments: {
                    type: 'array',
                    minItems: 1,
                    description: 'Comentarios a crear.',
                    items: {
                        type: 'object',
                        properties: {
                            text: { type: 'string', description: 'Texto del comentario, concreto y útil.' },
                            blockIndices: { type: 'array', items: { type: 'number' }, description: 'Índices reales de los bloques comentados.' },
                            selection: { type: 'string', description: 'Fragmento literal comentado, o cadena vacía si aplica al bloque completo.' },
                        },
                        required: ['text', 'blockIndices'],
                    },
                },
            },
            required: ['comments'],
        },
    },
    {
        name: 'edit_comments',
        description: 'Reescribe comentarios de revisión existentes. Úsala cuando el usuario pida cambiar el texto de un comentario.',
        parameters: {
            type: 'object',
            properties: {
                comments: {
                    type: 'array',
                    minItems: 1,
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: 'ID del comentario.' },
                            text: { type: 'string', description: 'Nuevo texto completo.' },
                        },
                        required: ['id', 'text'],
                    },
                },
            },
            required: ['comments'],
        },
    },
    {
        name: 'read_comments',
        description: 'Devuelve los comentarios de revisión pendientes del documento (id, texto, bloques y fragmento señalado). Llámala antes de atender, resolver, editar o marcar comentarios: los ids que necesitan edit_comments y mark_comments_resolved salen de aquí.',
        parameters: { type: 'object', properties: {} },
    },
    {
        name: 'mark_comments_resolved',
        description: 'Marca como resueltos los comentarios de revisión que tus cambios atendieron por completo. Llámala después de aplicar los cambios.',
        parameters: {
            type: 'object',
            properties: {
                ids: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'IDs de los comentarios resueltos.' },
            },
            required: ['ids'],
        },
    },
    {
        name: 'remember_preference',
        description: 'Guarda un dato duradero que el usuario declaró explícitamente, en cualquier idioma, para recordarlo en próximas conversaciones. Clasifícalo tú con category; el sistema no lo infiere.',
        parameters: {
            type: 'object',
            properties: {
                key: { type: 'string', description: 'Nombre corto del dato, en el idioma del usuario.' },
                value: { type: 'string', description: 'Descripción concisa del dato, en el idioma del usuario.' },
                category: {
                    type: 'string',
                    enum: ['preference', 'project_fact', 'feedback', 'reference_style'],
                    description: 'preference: gusto o preferencia general (informativa). project_fact: dato fijo del usuario o su trabajo (institución, curso, docente, autoría). feedback: corrección o instrucción recurrente que debe aplicarse en adelante ("siempre/nunca haz X"). reference_style: preferencia sobre citas, referencias o formato.',
                },
            },
            required: ['key', 'value', 'category'],
        },
    },
];

const SESSION_TOOL_NAMES = new Set(AGENT_SESSION_TOOLS.map(tool => tool.name));

/** Replaces the JSON-era comment tools with the agent versions and adds the session tools. */
export function withAgentSessionTools(declarations: ToolDeclaration[]): ToolDeclaration[] {
    return [...declarations.filter(tool => !SESSION_TOOL_NAMES.has(tool.name)), ...AGENT_SESSION_TOOLS];
}

export function isAgentSessionTool(name: string): boolean {
    return SESSION_TOOL_NAMES.has(name);
}

function asArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function asText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

/** Records the call in `outputs` and returns the result the model reads. */
export function runAgentSessionTool(call: ToolCall, outputs: AgentSessionOutputs, pendingComments: PendingComment[] = []): string {
    const args = (call.args ?? {}) as Record<string, unknown>;

    if (call.name === 'add_comments') {
        const comments = asArray(args.comments)
            .map(item => item as Record<string, unknown>)
            .map(item => ({
                text: asText(item?.text),
                blockIndices: asArray(item?.blockIndices).map(Number).filter(Number.isInteger),
                selection: asText(item?.selection),
            }))
            .filter(comment => comment.text);
        if (comments.length === 0) return 'Error: add_comments requiere al menos un comentario con texto.';
        outputs.newComments.push(...comments);
        return `${comments.length} comentario(s) agregado(s). Se mostrarán en el documento al terminar.`;
    }

    if (call.name === 'edit_comments') {
        const edits = asArray(args.comments)
            .map(item => item as Record<string, unknown>)
            .map(item => ({ id: asText(item?.id), text: asText(item?.text) }))
            .filter(edit => edit.id && edit.text);
        if (edits.length === 0) return 'Error: edit_comments requiere al menos un comentario con id y texto.';
        outputs.editedComments.push(...edits);
        return `${edits.length} comentario(s) actualizado(s).`;
    }

    if (call.name === 'read_comments') {
        if (pendingComments.length === 0) return 'No hay comentarios de revisión pendientes en el documento.';
        return `COMENTARIOS PENDIENTES (${pendingComments.length}):\n${JSON.stringify(pendingComments)}`;
    }

    if (call.name === 'mark_comments_resolved') {
        const ids = asArray(args.ids).map(asText).filter(Boolean);
        if (ids.length === 0) return 'Error: mark_comments_resolved requiere al menos un id.';
        for (const id of ids) if (!outputs.resolvedCommentIds.includes(id)) outputs.resolvedCommentIds.push(id);
        return `${ids.length} comentario(s) marcado(s) como resuelto(s).`;
    }

    if (call.name === 'remember_preference') {
        const key = asText(args.key);
        const value = asText(args.value);
        if (!key || !value) return 'Error: remember_preference requiere key y value.';
        const category = normalizeMemoryCategory(args.category);
        outputs.memory = [...outputs.memory.filter(entry => entry.key !== key), { key, value, category }];
        return `Preferencia "${key}" guardada.`;
    }

    return `Error: herramienta de sesión desconocida "${call.name}".`;
}
