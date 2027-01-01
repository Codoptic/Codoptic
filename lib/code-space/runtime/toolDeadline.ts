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
  /** Questions to the person that are open now, when the first of them was asked, and the time already spent on earlier ones. */
  asking: number;
  askedAt: number;
  askedMs: number;
  /** The call this one was made from, when it has a limit too: its clock stops as well. */
  parent?: WriteScope;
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
 * Waits for the person, with the call's clock stopped. The limit is for the tool's own work: an edit whose approval card was open
 * for more than a minute used to be cancelled under it, and the later Approve did nothing (found 1 Jan 2027).
 */
export async function whilePersonDecides<T>(wait: () => Promise<T>): Promise<T> {
  const scopes: WriteScope[] = [];
  for (let scope = writeScope.getStore(); scope; scope = scope.parent) scopes.push(scope);
  for (const scope of scopes) if (scope.asking++ === 0) scope.askedAt = performance.now();
  try {
    return await wait();
  } finally {
    for (const scope of scopes) if (--scope.asking === 0) scope.askedMs += performance.now() - scope.askedAt;
  }
}

/** How long a call has worked: the time since it started, without the time a person took to answer. */
function workedMs(scope: WriteScope, startedAt: number): number {
  const now = performance.now();
  return now - startedAt - scope.askedMs - (scope.asking ? now - scope.askedAt : 0);
}

/**
 * Tools that wait on the user, run a helper loop, or enforce their own longer limit. Their declared timeout is not
 * applied at dispatch, because cutting them short would abandon a wait or a run that is still working (audit F8).
 */
const DEADLINE_EXEMPT_TOOLS = new Set(['spawn_subagent', 'wait_subagents', 'ask_clarifying_questions', 'run_command', 'deep_research', 'user_browser', 'computer', 'wait_for', 'start_run', 'manage_schedule', 'message_run']);
/** Tools whose every disk write goes through `beginWrite`. */
const GUARDED_WRITERS = new Set(['edit_file', 'create_files', 'apply_patch', 'restore_checkpoint']);
/** How long a write that has begun may take to finish after the limit. */
const SETTLE_MS = 30_000;
/** The shortest wait before looking again whether the person has answered. */
const ASKING_LOOK_MS = 250;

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
  const scope: WriteScope = { stopped: false, writing: false, asking: 0, askedAt: 0, askedMs: 0, parent: writeScope.getStore() };
  const startedAt = performance.now();
  const work = writeScope.run(scope, start);
  // The timer is set again for the time still left, as long as a person is being asked or was asked meanwhile.
  for (let left = declaredMs; ; left = Math.max(declaredMs - workedMs(scope, startedAt), ASKING_LOOK_MS)) {
    const result = await within(work, left);
    if (result !== LATE) return result;
    if (!scope.asking && (!scope.askedMs || workedMs(scope, startedAt) >= declaredMs)) break;
  }
  scope.stopped = true;
  if (!scope.writing) throw new ToolDeadlineError(name, declaredMs, GUARDED_WRITERS.has(name) ? 'not_written' : 'unknown');
  const settled = await within(work, settleMs);
  if (settled !== LATE) return settled;
  throw new ToolDeadlineError(name, declaredMs, 'write_unfinished');
}
