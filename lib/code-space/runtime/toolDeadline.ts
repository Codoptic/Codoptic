import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A tool's time limit, and the point after which its work can no longer be taken back.
 *
 * The limit used to race the work and tell the model the tool "was stopped", while an edit carried on and landed later: the
 * model then repeated an edit that was already there (platform audit, 2026-12-23). Now a write asks `beginWrite` first. If
 * the limit has passed, the write is refused, so nothing lands behind the model's back. If writing has begun, the call
 * waits for it and returns what really happened.
 */
interface WriteScope {
  stopped: boolean;
  writing: boolean;
}

const writeScope = new AsyncLocalStorage<WriteScope>();

/** Called immediately before the first byte is written. Throws when the call's time limit has already passed. */
export function beginWrite(): void {
  const scope = writeScope.getStore();
  if (!scope) return;
  if (scope.stopped) throw new Error('The time limit passed before this write started, so it was not made.');
  scope.writing = true;
}

/**
 * Tools that wait on the user, run a helper loop, or enforce their own longer limit. Their declared timeout is not
 * applied at dispatch, because cutting them short would abandon a wait or a run that is still working (audit F8).
 */
const DEADLINE_EXEMPT_TOOLS = new Set(['spawn_subagent', 'ask_clarifying_questions', 'run_command', 'deep_research', 'user_browser', 'computer', 'wait_for', 'start_run', 'manage_schedule', 'message_run']);
/** Tools whose every disk write goes through `beginWrite`. */
const GUARDED_WRITERS = new Set(['edit_file', 'create_files', 'apply_patch', 'restore_checkpoint']);
/** How long a write that has begun may take to finish after the limit. */
const SETTLE_MS = 30_000;

export type DeadlineOutcome = 'not_written' | 'write_unfinished' | 'unknown';

const OUTCOME_TEXT: Record<DeadlineOutcome, string> = {
  not_written: 'It was stopped and nothing was written. Try a smaller change.',
  write_unfinished: 'It had started writing and has not reported back. Read the files before you change them again.',
  unknown: 'Its result was not waited for, and if it changes anything that may still happen: check before you repeat it. Try a narrower request, or a different tool.',
};

export class ToolDeadlineError extends Error {
  constructor(readonly toolName: string, readonly limitMs: number, readonly outcome: DeadlineOutcome = 'unknown') {
    super(`${toolName} did not finish within ${Math.round(limitMs / 1000)} s. ${OUTCOME_TEXT[outcome]}`);
    this.name = 'ToolDeadlineError';
  }
}

const LATE = Symbol('late');

async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Runs a tool under its declared limit. An overrun gives the model an error that says truthfully what became of the work. */
export async function withToolDeadline<T>(name: string, start: () => Promise<T>, declaredMs: number | undefined, settleMs = SETTLE_MS): Promise<T> {
  if (!declaredMs || DEADLINE_EXEMPT_TOOLS.has(name)) return start();
  const scope: WriteScope = { stopped: false, writing: false };
  const work = writeScope.run(scope, start);
  const result = await within(work, declaredMs);
  if (result !== LATE) return result;
  scope.stopped = true;
  if (!scope.writing) throw new ToolDeadlineError(name, declaredMs, GUARDED_WRITERS.has(name) ? 'not_written' : 'unknown');
  const settled = await within(work, settleMs);
  if (settled !== LATE) return settled;
  throw new ToolDeadlineError(name, declaredMs, 'write_unfinished');
}
