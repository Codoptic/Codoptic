import { createHash } from 'node:crypto';
/**
 * Human-in-the-loop approval for parked tool calls.
 *
 * Root Cause vs Logic (H9): the waiter was registered only after two awaited event emits, so an
 * approval landing in that gap found no waiter and the call then waited forever; there was no
 * timeout; aborted calls leaked in `parked`; and "approve for session" was written but never
 * read. Decisions that arrive before the waiter are now buffered, waits time out, every exit
 * path clears state, and session approvals are scoped to one run and actually honoured.
 */
export interface ParkedToolCall {
  toolCallId: string;
  runId: string;
  name: string;
  input: Record<string, unknown>;
  cwd?: string;
  createdAt: number;
}

export type ApprovalDecision = 'approved' | 'rejected';
export type ApprovalOutcome = ApprovalDecision | 'timeout';

/** How long a parked call waits for a human before it is treated as rejected. */
export const APPROVAL_TIMEOUT_MS = 15 * 60_000;

const parked = new Map<string, ParkedToolCall>();
const early = new Map<string, ApprovalDecision>();
const waiters = new Map<string, (decision: ApprovalOutcome) => void>();
const sessionApprovals = new Set<string>();

export function parkToolCall(call: ParkedToolCall): void {
  parked.set(call.toolCallId, call);
}

export function takeParkedToolCall(toolCallId: string): ParkedToolCall | undefined {
  const call = parked.get(toolCallId);
  parked.delete(toolCallId);
  return call;
}

export function getParkedToolCall(toolCallId: string): ParkedToolCall | undefined {
  return parked.get(toolCallId);
}

export function listParkedToolCalls(runId: string): ParkedToolCall[] {
  return [...parked.values()].filter((call) => call.runId === runId);
}

/** Session-approval key: one run, one tool, one exact target (path, or command plus args). */
export function sessionApprovalKey(name: string, input: Record<string, unknown>, runId = ''): string {
  const path = typeof input.path === 'string' ? input.path : '';
  const command = typeof input.command === 'string' ? input.command : '';
  const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === 'string').join('\u0000') : '';
  // A call with neither path nor command (edit_file's edits[], create_files, browser_eval) approves only
  // its exact input. A shared '*' let one approval cover every later call of that tool (audit TL-2).
  const target = path || (command ? `${command}\u0000${args}` : createHash('sha256').update(JSON.stringify(input)).digest('hex'));
  return `${runId}\u0001${name}\u0001${target}`;
}

export function approveForSession(key: string): void {
  sessionApprovals.add(key);
}

export function isApprovedForSession(key: string): boolean {
  return sessionApprovals.has(key);
}

/** Forget every session approval for a run (call when the run ends). */
export function clearSessionApprovals(runId: string): void {
  for (const key of sessionApprovals) if (key.startsWith(`${runId}\u0001`)) sessionApprovals.delete(key);
}

export function waitForApproval(
  toolCallId: string,
  signal?: AbortSignal,
  timeoutMs = APPROVAL_TIMEOUT_MS,
): Promise<ApprovalOutcome> {
  const buffered = early.get(toolCallId);
  if (buffered) {
    early.delete(toolCallId);
    parked.delete(toolCallId);
    return Promise.resolve(buffered);
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      parked.delete(toolCallId);
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve('timeout');
    }, Math.max(1, timeoutMs));
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      waiters.delete(toolCallId);
      parked.delete(toolCallId);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    waiters.set(toolCallId, (decision) => {
      cleanup();
      resolve(decision);
    });
  });
}

/**
 * Deliver a human decision. Returns true when a waiting call resumed now, or when the call is
 * parked and the decision was buffered for the waiter that is about to register.
 */
export function resolveApproval(toolCallId: string, decision: ApprovalDecision): boolean {
  const waiter = waiters.get(toolCallId);
  if (waiter) {
    waiter(decision);
    return true;
  }
  if (parked.has(toolCallId)) {
    early.set(toolCallId, decision);
    return true;
  }
  return false;
}

/** Test hook. */
export function resetPendingApprovals(): void {
  parked.clear();
  early.clear();
  waiters.clear();
  sessionApprovals.clear();
}
