export interface ReasoningStep {
  /** 'message' is prose the agent wrote between tool calls. */
  phase: 'plan' | 'skill_route' | 'execute' | 'verify' | 'reflect' | 'thought' | 'message';
  stepIndex: number;
  label: string;
  detail: string;
  fullText?: string;
  status?: 'pending' | 'running' | 'completed' | 'failed';
  confidence?: number;
  toolName?: string;
  /** Native web searches: 'search', 'open_page' or 'find_in_page'. */
  searchAction?: string;
  outcome?: 'ok' | 'partial' | 'skipped' | 'failed';
}

export interface TaskPlan {
  taskType: string;
  steps: string[];
  estimatedLoops: number;
  selectedSkills: string[];
}

export interface VerificationCheck {
  name: string;
  result: 'ok' | 'warning' | 'fail';
  detail: string;
}

export interface VerificationResult {
  passed: boolean;
  checks: VerificationCheck[];
  corrections: string[];
}

export interface ChatImageAttachment {
  name: string;
  data: string;
  mimeType: string;
}

export interface CostInfo {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens?: number;
  billableInputTokens?: number;
  durationMs?: number;
  inputCost?: number;
  outputCost?: number;
  totalCost: number;
  currency: string;
  /** 'subscription': covered by the user's plan, so no per-token cost is shown. */
  billing?: 'subscription';
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string[];
  thinkingStream?: string;
  activityLabel?: string;
  selectionPreview?: string;
  images?: ChatImageAttachment[];
  attachments?: import('@/lib/media/types').MediaAttachment[];
  mediaJob?: import('@/lib/media/types').MediaJob;
  mediaJobs?: import('@/lib/media/types').MediaJob[];
  sources?: Array<{ title: string; uri: string; kind?: 'web' | 'bibliographic' }>;
  /** What the agent read, searched or queried in attached folders during this answer. */
  projectActivity?: import('@/lib/media/types').ProjectActivity[];
  reasoningSteps?: ReasoningStep[];
  taskPlan?: TaskPlan;
  verificationResult?: VerificationResult;
  checkpoint?: { id: string; label: string };
  /** Server job that writes this answer; lets a reloaded page pick the turn back up. */
  jobId?: string;
  costInfo?: CostInfo;
  /** Blocks this answer changed in the document; «Ver cambios» marks them again. */
  documentChanges?: import('./pageHelpers').DocumentChanges;
  planApproval?: {
    status: 'pending' | 'approved' | 'rejected';
    originalUserRequest?: string;
    noChangesNeeded?: boolean;
  };
  /** The answer stopped before finishing (provider error, step limit); `summary` lists what it already did. */
  resume?: { summary: string; continued?: boolean };
}

/** Prompt «Continuar» sends; the summary of the unfinished answer travels with it in the history. */
export const CONTINUE_PROMPT = 'Continúa la tarea anterior desde donde quedó. Revisa el documento actual, no repitas los cambios ya aplicados y completa lo que falta.';

/**
 * A chat message as the server receives it in `history`. An unfinished answer
 * carries the list of actions it already did, so the next turn knows them
 * (the visible answer only says it was interrupted).
 */
export function toHistoryEntry(m: ChatMessage) {
  const content = typeof m.content === 'string' ? m.content : '';
  return {
    role: m.role,
    content: m.resume ? `${content}\n\n[Progreso de esta respuesta interrumpida]\n${m.resume.summary}` : content,
    attachments: m.attachments,
    images: m.images,
  };
}

export function repairVisibleText(value: string | null | undefined): string {
  if (!value) return '';
  let current = value;

  const tryLatin1Utf8 = (input: string) => {
    try {
      const bytes = Uint8Array.from(Array.from(input, (char) => char.charCodeAt(0) & 0xff));
      const decoded = new TextDecoder('utf-8').decode(bytes);
      return decoded && !decoded.includes('\uFFFD') ? decoded : input;
    } catch {
      return input;
    }
  };

  const tryEscapeDecode = (input: string) => {
    try {
      const decoded = decodeURIComponent(escape(input));
      return decoded && !decoded.includes('\uFFFD') ? decoded : input;
    } catch {
      return input;
    }
  };

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!/[ÃÂâ]/.test(current)) break;
    try {
      const decoded = tryEscapeDecode(tryLatin1Utf8(current));
      if (!decoded || decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }

  return current
    .replace(/Â·/g, '·')
    .replace(/â€¦/g, '...')
    .replace(/â€œ/g, '"')
    .replace(/â€/g, '"')
    .replace(/â€"/g, '-')
    .replace(/â€"/g, '-')
    .replace(/â€˜|â€™/g, "'")
    .replace(/Â/g, '');
}
