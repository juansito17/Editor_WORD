export interface ReasoningStep {
  phase: 'plan' | 'skill_route' | 'execute' | 'verify' | 'reflect' | 'thought';
  stepIndex: number;
  label: string;
  detail: string;
  fullText?: string;
  status?: 'pending' | 'running' | 'completed' | 'failed';
  confidence?: number;
  toolName?: string;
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
  reasoningSteps?: ReasoningStep[];
  taskPlan?: TaskPlan;
  verificationResult?: VerificationResult;
  checkpoint?: { id: string; label: string };
  costInfo?: CostInfo;
  planApproval?: {
    status: 'pending' | 'approved' | 'rejected';
    originalUserRequest?: string;
    noChangesNeeded?: boolean;
  };
}

type DisplayStepState = 'running' | 'pending' | 'completed' | 'failed';

export function getDisplayStepState(step: ReasoningStep, msgFinished: boolean): DisplayStepState {
  if (msgFinished) return step.outcome === 'failed' ? 'failed' : 'completed';
  if (step.outcome === 'failed' || step.status === 'failed') return 'failed';
  if (step.status === 'completed') return 'completed';
  if (step.status === 'running') return 'running';
  return 'pending';
}

export function getProcessSummary(steps: ReasoningStep[], msgFinished: boolean, taskPlan?: TaskPlan) {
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
