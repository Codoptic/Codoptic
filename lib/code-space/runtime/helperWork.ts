import type { ChatMessage } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';
import { redactSecretText } from '@/lib/security/secrets';
import type { HelperState } from './helperBoard';

/**
 * What each helper of a run did, for the person to open and read: one that works in the background and one the main agent waits
 * for. While it works its conversation is read as it stands; once it ends only the readable steps are kept.
 */
export interface HelperStep {
  kind: 'said' | 'did';
  text: string;
  /** What a tool answered, shortened. */
  detail?: string;
  failed?: boolean;
}

interface HelperWork {
  runId: string;
  id: string;
  role: string;
  task: string;
  files?: string[];
  startedAt: number;
  endedAt?: number;
  state: HelperState;
  read?: () => ChatMessage[];
  steps: HelperStep[];
  stop: AbortController;
  report?: string;
}

const KEPT = 80;
const STEPS_SHOWN = 200;
const work = processShared('helperWork', () => new Map<string, HelperWork>());
const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

/** The part of a tool call that says what it was about: the file, the command, the search, or the question. */
function subject(input: Record<string, unknown> | undefined): string {
  for (const key of ['command', 'path', 'filePath', 'pattern', 'query', 'url', 'question', 'jobId', 'id', 'summary']) if (typeof input?.[key] === 'string') return clip(String(input[key]).split('\n')[0]!, 200);
  const files = input?.files ?? input?.edits ?? input?.paths;
  if (Array.isArray(files)) return clip(files.map((file) => (typeof file === 'string' ? file : String((file as { path?: unknown }).path ?? ''))).filter(Boolean).join(', '), 200);
  return '';
}

/** A helper's conversation as steps, newest last. The task it was given is shown apart from them. */
export function helperSteps(messages: readonly ChatMessage[]): HelperStep[] {
  const steps: HelperStep[] = [];
  const calls = new Map<string, HelperStep>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (message.content.trim()) steps.push({ kind: 'said', text: clip(redactSecretText(message.content.trim()), 4_000) });
      for (const call of message.toolCalls ?? []) {
        // Its last call is its report, which is shown below the steps.
        if (call.name === 'attempt_completion') continue;
        const step: HelperStep = { kind: 'did', text: redactSecretText([call.name, subject(call.input)].filter(Boolean).join(' ')) };
        calls.set(call.id, step);
        steps.push(step);
      }
    }
    for (const result of message.toolResults ?? []) {
      const step = calls.get(result.toolCallId);
      if (step) Object.assign(step, { detail: clip(redactSecretText(result.content), 2_000), ...(result.isError ? { failed: true } : {}) });
    }
  }
  return steps.slice(-STEPS_SHOWN);
}

const keyOf = (runId: string, id: string) => `${runId}/${id}`;

/** Called as a helper starts, or goes on with a new task. Its `signal` is aborted when the person stops it. */
export function beginHelperWork(init: { runId: string; id: string; role: string; task: string; files?: string[]; read: () => ChatMessage[] }): { signal: AbortSignal; end(state: HelperState, report?: string): void } {
  const entry: HelperWork = { ...init, startedAt: Date.now(), state: 'running', steps: [], stop: new AbortController() };
  work.delete(keyOf(init.runId, init.id));
  work.set(keyOf(init.runId, init.id), entry);
  for (const [key, old] of work) {
    if (work.size <= KEPT) break;
    if (old.state !== 'running') work.delete(key);
  }
  return {
    signal: entry.stop.signal,
    end: (state, report) => {
      if (entry.state !== 'running') return;
      entry.steps = helperSteps(init.read());
      Object.assign(entry, { state, report, endedAt: Date.now(), read: undefined });
    },
  };
}

export function helperWorkOf(runId: string): HelperWork[] {
  return [...work.values()].filter((entry) => entry.runId === runId);
}

export function readHelperWork(runId: string, id: string): { task: string; steps: HelperStep[]; report?: string } | null {
  const entry = work.get(keyOf(runId, id));
  return entry ? { task: entry.task, steps: entry.read ? helperSteps(entry.read()) : entry.steps, report: entry.report } : null;
}

/** Ends one helper. The main agent goes on, and is told the person stopped it. */
export function stopHelperWork(runId: string, id: string): boolean {
  const entry = work.get(keyOf(runId, id));
  if (entry?.state !== 'running' || entry.stop.signal.aborted) return false;
  entry.stop.abort();
  return true;
}
