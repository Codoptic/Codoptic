import { redactSecretText } from '@/lib/security/secrets';

/**
 * What another agent needs to follow a run, worked out from the run's events: its latest answer, the files it reports
 * changing, and the checks it ran. Text is redacted and cut short here, so a caller never gets a raw log.
 */

export interface RunCheck {
  command: string;
  status: string;
  reason?: string;
}

export interface RunSnapshot {
  lastSequence: number;
  phase: string | null;
  latestSummary: string | null;
  changedFiles: string[];
  checks: RunCheck[];
}

const SUMMARY_CHARS = 2_000;
const FILE_LIMIT = 200;
const CHECK_LIMIT = 20;
const TEXT_CHARS = 200;

interface EventLike {
  type: string;
  sequence?: number;
  payload?: unknown;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const clip = (value: string, chars: number): string => redactSecretText(value).slice(0, chars);

export function summariseRun(events: EventLike[]): RunSnapshot {
  let lastSequence = 0;
  let phase: string | null = null;
  let answer: string | null = null;
  let completedSummary: string | null = null;
  let changedFiles: string[] = [];
  const checks = new Map<string, RunCheck>();

  for (const event of events) {
    if (typeof event.sequence === 'number') lastSequence = Math.max(lastSequence, event.sequence);
    const payload = record(event.payload);
    switch (event.type) {
      case 'plan.updated':
        if (typeof payload.phase === 'string') phase = clip(payload.phase, TEXT_CHARS);
        break;
      case 'message.assistant.completed':
        if (typeof payload.content === 'string' && payload.content.trim()) answer = payload.content;
        break;
      case 'run.completed':
        if (Array.isArray(payload.filesChanged)) changedFiles = payload.filesChanged.filter((item): item is string => typeof item === 'string');
        if (typeof payload.summary === 'string' && payload.summary.trim()) completedSummary = payload.summary;
        break;
      case 'validation.started':
      case 'validation.completed':
      case 'validation.failed': {
        if (typeof payload.command !== 'string') break;
        const command = clip(payload.command, TEXT_CHARS);
        // Keep the latest result per command, and the order each command first ran in.
        checks.delete(command);
        checks.set(command, {
          command,
          status: typeof payload.status === 'string' ? clip(payload.status, TEXT_CHARS) : event.type.slice('validation.'.length),
          ...(typeof payload.reason === 'string' ? { reason: clip(payload.reason, TEXT_CHARS) } : {}),
        });
        break;
      }
      default:
        break;
    }
  }

  const summary = answer ?? completedSummary;
  return {
    lastSequence,
    phase,
    latestSummary: summary === null ? null : clip(summary, SUMMARY_CHARS),
    changedFiles: changedFiles.slice(0, FILE_LIMIT).map((file) => clip(file, TEXT_CHARS)),
    checks: [...checks.values()].slice(-CHECK_LIMIT),
  };
}
