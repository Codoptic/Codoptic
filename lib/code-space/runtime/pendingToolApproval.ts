import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { processShared } from '@/lib/processShared';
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
  /** When it is declined by itself, for a run with a limit. */
  expiresAt?: number;
  /** For a question about a folder, which belongs to no run: why it is asked, and what a tool server would run. Needs you shows both. */
  reason?: string;
  card?: string;
  /** The permission rule "always allow" would save for this call. Set only when an allow rule would lift this approval. */
  suggestedRule?: string;
  /** "Allow for this run" covers this website, as one browser and address. Set only by the browser tool. */
  grant?: string;
  /** Asked each time: "allow for this run" would do nothing, unless it names a grant. */
  everyTime?: boolean;
  /** The macOS permission to set up first, which has to be done at the Mac. */
  setup?: 'accessibility' | 'screen';
  /** Not a permission: something only the person can do on a page, in these words. Answered when it is done. */
  yours?: string;
}

export type ApprovalDecision = 'approved' | 'rejected';
export type ApprovalOutcome = ApprovalDecision | 'timeout';

/**
 * How long a parked call waits for a person before it is treated as not approved. 0 means no limit, which is the
 * default: a question stays until it is answered, the run is stopped, or the server stops (Claude Code's own prompt
 * does not time out). CODE_SPACE_APPROVAL_TIMEOUT_MS sets a limit, at least one second, for an operator who wants one.
 */
export const APPROVAL_TIMEOUT_MS = 0;

/**
 * A goal run goes on without the person, so a question nobody answers is declined after this long and the agent finds other work
 * (confirmed by the owner, 25 December). CODE_SPACE_APPROVAL_TIMEOUT_MS overrides it.
 */
export const GOAL_APPROVAL_TIMEOUT_MS = 10 * 60_000;

export function goalApprovalTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  return approvalTimeoutMs(env) || GOAL_APPROVAL_TIMEOUT_MS;
}

export function approvalTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env.CODE_SPACE_APPROVAL_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 1_000 ? value : APPROVAL_TIMEOUT_MS;
}

/** How long a restored approval is kept for the record when no timeout applies. Its run is gone, so it cannot be answered. */
export const RESTORED_RETENTION_MS = 24 * 60 * 60_000;

const parked = processShared('pendingToolApproval.parked', () => new Map<string, ParkedToolCall>());
/**
 * Approvals a previous process parked, restored at boot for the record (audit E1). Their run is gone, so they can be
 * listed but never answered: claimApprovalDecision refuses them.
 */
const restored = processShared('pendingToolApproval.restored', () => new Map<string, ParkedToolCall>());
/** The expiry each restored approval was stored with. */
const restoredExpiry = processShared('pendingToolApproval.restoredExpiry', () => new Map<string, number>());
const early = processShared('pendingToolApproval.early', () => new Map<string, ApprovalDecision>());
const waiters = processShared('pendingToolApproval.waiters', () => new Map<string, (decision: ApprovalOutcome) => void>());
const sessionApprovals = processShared('pendingToolApproval.sessionApprovals', () => new Set<string>());
/** Calls whose one answer has been taken (audit API-5). Kept until the waiter consumes the decision. */
const claimed = processShared('pendingToolApproval.claimed', () => new Set<string>());

/** Where parked approvals are written. Under CODOPTIC_STATE_DIR when set, otherwise the user's Codoptic folder. */
function approvalsFile(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  return path.join(base, 'approvals', 'parked.json');
}

/**
 * Writes every live parked or restored approval with its expiry. Tests write nothing unless CODOPTIC_STATE_DIR names a
 * temporary folder, so a test run never touches the user's home folder.
 */
function persistParked(now = Date.now()): void {
  if (process.env.VITEST && !process.env.CODOPTIC_STATE_DIR) return;
  const entries = [
    // A live call expires by the current setting. A restored one keeps the expiry it was written with: a changed timeout
    // setting after a restart must neither drop nor extend a record whose run is gone (QA2 F6).
    ...[...parked.values()].map((call) => ({ call, expiresAt: call.expiresAt ?? call.createdAt + (approvalTimeoutMs() || RESTORED_RETENTION_MS) })),
    ...[...restored.values()].map((call) => ({ call, expiresAt: restoredExpiry.get(call.toolCallId) ?? call.createdAt + RESTORED_RETENTION_MS })),
  ]
    // The file is a record, never executed, so secret-shaped values are scrubbed before it is written (audit E1).
    .map(({ call, expiresAt }) => ({ ...call, input: redactSecretsDeep(call.input) as Record<string, unknown>, expiresAt }))
    .filter((entry) => entry.expiresAt > now);
  const file = approvalsFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(entries, null, 2), { mode: 0o600 });
  renameSync(temp, file);
}

/** Removes a parked call and records the change on disk. */
function forgetParked(toolCallId: string): void {
  parked.delete(toolCallId);
  // A decision that arrived before the wait began belongs to this call only. Once the call is gone, a later call with the
  // same id must not inherit it (audit F-10).
  early.delete(toolCallId);
  persistParked();
}

/**
 * Restores the approvals a previous process left on disk. Those past their expiry are dropped. The rest are listed
 * for the record and cannot be answered, because the run that parked them has ended (audit E1, E3).
 */
export function restoreParkedApprovals(now = Date.now()): ParkedToolCall[] {
  let entries: Array<ParkedToolCall & { expiresAt?: number }> = [];
  try {
    entries = JSON.parse(readFileSync(approvalsFile(), 'utf8')) as typeof entries;
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  for (const entry of entries) {
    if (typeof entry.toolCallId !== 'string' || typeof entry.expiresAt !== 'number' || entry.expiresAt <= now) continue;
    restored.set(entry.toolCallId, entry);
    restoredExpiry.set(entry.toolCallId, entry.expiresAt);
  }
  persistParked(now);
  return [...restored.values()];
}

/** Approvals restored from disk after a restart. They are for the record only. */
export function listRestoredApprovals(): ParkedToolCall[] {
  return [...restored.values()];
}

/** Hands over what a stopped run was waiting for, once: the run that starts in its place asks again. */
export function takeRestoredApprovals(runId: string): ParkedToolCall[] {
  const taken = [...restored.values()].filter((call) => call.runId === runId);
  for (const call of taken) {
    restored.delete(call.toolCallId);
    restoredExpiry.delete(call.toolCallId);
  }
  if (taken.length) persistParked();
  return taken;
}

/**
 * Parks a call awaiting an answer. Returns false, and parks nothing, when that id is already waiting: a second call
 * sharing an id must not overwrite the first, or an approval for the first would resume the second (audit M4).
 */
export function parkToolCall(call: ParkedToolCall): boolean {
  if (parked.has(call.toolCallId)) return false;
  parked.set(call.toolCallId, call);
  persistParked();
  return true;
}

export function takeParkedToolCall(toolCallId: string): ParkedToolCall | undefined {
  const call = parked.get(toolCallId);
  forgetParked(toolCallId);
  return call;
}

export function getParkedToolCall(toolCallId: string): ParkedToolCall | undefined {
  return parked.get(toolCallId);
}

/** Whether a call is still waiting for its answer, parked or with a waiter. */
export const isAwaitingAnswer = (toolCallId: string): boolean => parked.has(toolCallId) || waiters.has(toolCallId);

export const listEveryParkedToolCall = (): ParkedToolCall[] => [...parked.values()];

export function listParkedToolCalls(runId: string): ParkedToolCall[] {
  return [...parked.values()].filter((call) => call.runId === runId);
}

/** Every parked call: each run's, and the folder questions that belong to no run. */
export function listAllParkedToolCalls(): ParkedToolCall[] {
  return [...parked.values()];
}

/** JSON with object keys sorted at every level, so equal inputs always serialise to the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Session-approval key: one run, one tool name, and the exact arguments (audit M-4). The key used to take a
 * `path` or `command` field alone, so an MCP call whose arguments had a `path` shared a key with every other
 * tool that used that path. Now the whole input is hashed, so a different tool or different arguments never match.
 */
export function sessionApprovalKey(name: string, input: Record<string, unknown>, runId = ''): string {
  const digest = createHash('sha256').update(canonicalJson(input)).digest('hex');
  return `${runId}\u0001${name}\u0001${digest}`;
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

export type ClaimResult = { ok: true } | { ok: false; reason: 'not_waiting' | 'already_answered' };

/**
 * Takes the one right to answer a parked call (audit API-5). The approve and reject routes claim before they act,
 * so a second answer, or an answer to a call that is no longer waiting, is refused rather than applied again
 * (a double approve used to apply a memory proposal twice).
 */
export function claimApprovalDecision(toolCallId: string): ClaimResult {
  if (restored.has(toolCallId)) return { ok: false, reason: 'not_waiting' };
  if (claimed.has(toolCallId)) return { ok: false, reason: 'already_answered' };
  if (!parked.has(toolCallId) && !waiters.has(toolCallId)) return { ok: false, reason: 'not_waiting' };
  claimed.add(toolCallId);
  return { ok: true };
}

/** Gives the claim back when the answer's side effect failed, so the user can answer again. */
export function releaseApprovalDecision(toolCallId: string): void {
  claimed.delete(toolCallId);
}

/** Forgets the claim for a call that was answered without a waiter (the workspace trust question). */
export function dropApprovalClaim(toolCallId: string): void {
  claimed.delete(toolCallId);
}

export function waitForApproval(
  toolCallId: string,
  signal?: AbortSignal,
  timeoutMs = approvalTimeoutMs(),
): Promise<ApprovalOutcome> {
  const buffered = early.get(toolCallId);
  if (buffered) {
    early.delete(toolCallId);
    forgetParked(toolCallId);
    claimed.delete(toolCallId);
    // A Stop beats an approval that arrived first: the tool must not run once the person has stopped the run (QA P-2).
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return Promise.resolve(buffered);
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      forgetParked(toolCallId);
      claimed.delete(toolCallId);
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    // No timer at all when there is no limit.
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          cleanup();
          resolve('timeout');
        }, Math.max(1, timeoutMs))
      : undefined;
    timer?.unref?.();
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      waiters.delete(toolCallId);
      forgetParked(toolCallId);
      claimed.delete(toolCallId);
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
/** Why a person rejected a call, as they wrote it; the refused tool result carries it to the model. */
const rejectionReasons = new Map<string, string>();

export function recordRejectionReason(toolCallId: string, reason: string): void {
  rejectionReasons.set(toolCallId, reason);
}

/** Takes the reason once: it is given to the model with the refusal, then forgotten. */
export function takeRejectionReason(toolCallId: string): string | undefined {
  const reason = rejectionReasons.get(toolCallId);
  rejectionReasons.delete(toolCallId);
  return reason;
}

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
  restored.clear();
  restoredExpiry.clear();
  early.clear();
  waiters.clear();
  sessionApprovals.clear();
  claimed.clear();
  rejectionReasons.clear();
}
