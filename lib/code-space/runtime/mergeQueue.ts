import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { runProjectChecks, type CheckContext, type CheckOutcome } from './copyChecks';
import { gitIn, unmergedPaths } from './mergeFiles';
import { operationIn } from './mergeSession';
import { copyIdFor, copyInUse, copyRecordFor, currentBranch, mergeSessionCopy, sessionCopyStatus } from './sessionCopy';
import { removeWorktree, worktreePath } from './worktreeManager';

/**
 * The merge queue: copies that are ready are merged into the project one at a time, in the order chosen. Each copy is first
 * brought up to date with the project and its checks run in the copy; only then is it merged. A problem holds that copy alone,
 * says why and what to do next, and the queue goes on with the copies that do not depend on it. It never forces, and it waits
 * while the person has uncommitted work in the project folder.
 */

export type QueueStatus = 'waiting' | 'running' | 'merged' | 'held' | 'skipped';
export type HoldKind = 'conflict' | 'checks' | 'approval' | 'in_use' | 'missing' | 'dependency' | 'other';

export interface QueueItem {
  /** The copy's id (the conversation's copy id). */
  id: string;
  sessionId: string;
  branch: string;
  title: string;
  status: QueueStatus;
  hold?: HoldKind;
  /** What happened and the next step, in plain words. */
  reason?: string;
  /** The last lines of a failed check. */
  failure?: { command: string; lines: string[] };
  /** A command that needs the person's OK before it runs. */
  pending?: string;
  /** Commands the person has said yes to. */
  approved?: string[];
  /** The person chose to merge without the checks passing (asked once in the screen). */
  skipChecks?: boolean;
  /** What the checks said when they passed or were already failing on the target branch. */
  checkNote?: string;
  addedAt: number;
  updatedAt: number;
}

export interface QueueState {
  paused: boolean;
  items: QueueItem[];
  /** Set when the project folder has uncommitted work, so the queue waits. */
  waitingFor?: string;
}

export type QueueRun = { ok: true; merged: string[]; held: string[]; waitingFor?: string } | { ok: false; reason: string };

export interface QueueDeps {
  inUse: (root: string, sessionId: string) => Promise<boolean>;
  checks: (dir: string, changed: string[], ctx: CheckContext) => Promise<CheckOutcome>;
}

const tipOfFolder = (dir: string): string => (gitIn(dir, ['rev-parse', 'HEAD']).stdout ?? '').trim();

export const defaultQueueDeps: QueueDeps = {
  inUse: copyInUse,
  checks: (dir, changed, ctx) => runProjectChecks(dir, changed, ctx, tipOfFolder(dir)),
};

/** What the queue is doing in this project right now: the copy, and the check command that is running. Not saved. */
const progress = new Map<string, { title: string; command?: string }>();
const stops = new Map<string, AbortController>();
export const queueProgress = (root: string) => progress.get(root) ?? null;

/** Stops the check that is running. The copy is held, so the person can retry it. */
export function stopQueue(root: string): { ok: true } | { ok: false; reason: string } {
  const controller = stops.get(root);
  if (!controller) return { ok: false, reason: 'Nothing is running in the queue.' };
  controller.abort();
  return { ok: true };
}

/** Sets a copy's check command to run once the person has named it. Nothing runs until they do. */
export function approveCheck(root: string, id: string, command: string): { ok: true } | { ok: false; reason: string } {
  const state = readQueue(root);
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return { ok: false, reason: 'That copy is not in the queue.' };
  if (item.pending !== command) return { ok: false, reason: `The queue is not waiting for a yes to run ${command}.` };
  state.items = state.items.map((entry) => (entry.id !== id ? entry : { ...entry, approved: [...(entry.approved ?? []), command], pending: undefined, status: 'waiting', hold: undefined, reason: undefined, updatedAt: Date.now() }));
  writeQueue(root, state);
  return { ok: true };
}

/** Merges a held copy without its checks, once the person has confirmed it. A conflict still holds it. */
export function mergeAnyway(root: string, id: string): { ok: true } | { ok: false; reason: string } {
  const state = readQueue(root);
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return { ok: false, reason: 'That copy is not in the queue.' };
  if (item.status !== 'held' || item.hold !== 'checks') return { ok: false, reason: 'Only a copy held by a failed check can be merged anyway.' };
  state.items = state.items.map((entry) => (entry.id !== id ? entry : { ...entry, skipChecks: true, status: 'waiting', hold: undefined, reason: undefined, updatedAt: Date.now() }));
  writeQueue(root, state);
  return { ok: true };
}

const FILE = 'merge-queue.json';
/** Projects with a run in progress in this process: a second run in the same project waits its turn by refusing. */
const running = new Set<string>();

const fileOf = (root: string) => projectStatePath(root, FILE);

/** The queue as saved. A run that was cut short (the app restarted) is held, not left looking as if it still runs. */
export function readQueue(root: string): QueueState {
  let state: QueueState = { paused: false, items: [] };
  try {
    const parsed = JSON.parse(readFileSync(fileOf(root), 'utf8')) as Partial<QueueState>;
    state = { paused: parsed.paused === true, items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    // No queue yet, or it is unreadable: an empty queue.
  }
  if (!running.has(root)) {
    state.items = state.items.map((item) => (item.status === 'running'
      ? { ...item, status: 'held' as const, hold: 'other' as const, reason: 'The app stopped part way through this copy. Check it, then retry or skip it.', updatedAt: Date.now() }
      : item));
  }
  return state;
}

function writeQueue(root: string, state: QueueState): void {
  const file = fileOf(root);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state), 'utf8');
  renameSync(temp, file);
}

/** Adds a copy that has changes to merge. A copy already in the queue is left where it is. */
export function addToQueue(root: string, sessionId: string): { ok: true } | { ok: false; reason: string } {
  const record = copyRecordFor(root, sessionId);
  if (!record) return { ok: false, reason: 'This conversation has no copy of the project, so there is nothing to queue.' };
  const status = sessionCopyStatus(root, sessionId);
  if (!status || status.changes.length === 0) return { ok: false, reason: `${record.branch} has no changes to merge yet, so it was not queued.` };
  const state = readQueue(root);
  const id = copyIdFor(sessionId);
  if (state.items.some((item) => item.id === id && item.status !== 'merged' && item.status !== 'skipped')) return { ok: true };
  const now = Date.now();
  const title = record.branch.replace(/^codoptic\//, '').replace(/-[0-9a-f]{6}$/, '').replace(/-/g, ' ');
  state.items = [...state.items.filter((item) => item.id !== id), { id, sessionId, branch: record.branch, title, status: 'waiting', addedAt: now, updatedAt: now }];
  writeQueue(root, state);
  return { ok: true };
}

/** Removes a copy from the queue. A copy being merged right now is not removed. */
export function removeFromQueue(root: string, id: string): { ok: true } | { ok: false; reason: string } {
  const state = readQueue(root);
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return { ok: false, reason: 'That copy is not in the queue.' };
  if (item.status === 'running') return { ok: false, reason: 'That copy is being merged right now. Wait for it to finish.' };
  state.items = state.items.filter((entry) => entry.id !== id);
  writeQueue(root, state);
  return { ok: true };
}

/** Puts the waiting copies in the order given; copies not named keep their place after them. */
export function reorderQueue(root: string, order: string[]): { ok: true } | { ok: false; reason: string } {
  const state = readQueue(root);
  const waiting = state.items.filter((item) => item.status === 'waiting');
  const named = order.map((id) => waiting.find((item) => item.id === id)).filter((item): item is QueueItem => Boolean(item));
  const rest = waiting.filter((item) => !named.includes(item));
  const sorted = [...named, ...rest];
  let next = 0;
  state.items = state.items.map((item) => (item.status === 'waiting' ? sorted[next++]! : item));
  writeQueue(root, state);
  return { ok: true };
}

/** Pauses or resumes the queue. A paused queue starts nothing; a run already under way finishes its copy. */
export function setQueuePaused(root: string, paused: boolean): void {
  const state = readQueue(root);
  state.paused = paused;
  writeQueue(root, state);
}

/** A held copy goes back to waiting, or a copy is skipped: it stays listed, and the queue does not merge it. */
export function changeHeld(root: string, id: string, action: 'retry' | 'skip'): { ok: true } | { ok: false; reason: string } {
  const state = readQueue(root);
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return { ok: false, reason: 'That copy is not in the queue.' };
  if (item.status === 'running') return { ok: false, reason: 'That copy is being merged right now.' };
  const now = Date.now();
  state.items = state.items.map((entry) => (entry.id !== id ? entry : action === 'retry'
    ? { ...entry, status: 'waiting', hold: undefined, reason: undefined, updatedAt: now }
    : { ...entry, status: 'skipped', hold: undefined, reason: 'Skipped. It is not merged until you add it again.', updatedAt: now }));
  writeQueue(root, state);
  return { ok: true };
}

/** Tracked changes in the project folder that are not Codoptic's own state. The queue waits while there are any. */
function uncommittedInProject(root: string): string[] {
  return (gitIn(root, ['status', '--porcelain', '--untracked-files=no']).stdout ?? '').split('\n').filter(Boolean).map((line) => line.slice(3));
}

/** The folder a copy is updated in: the copy's own folder when it is there, otherwise a folder made on its branch for this run. */
function updateFolder(root: string, sessionId: string, branch: string): { dir: string; madeHere: boolean } | { problem: string } {
  const own = worktreePath(root, copyIdFor(sessionId));
  if (existsSync(own) && currentBranch(own) === branch) return { dir: own, madeHere: false };
  const dest = worktreePath(root, `queue-${copyIdFor(sessionId)}`);
  if (existsSync(dest)) return { dir: dest, madeHere: false };
  const made = gitIn(root, ['worktree', 'add', dest, branch]);
  return made.status === 0 ? { dir: dest, madeHere: true } : { problem: `Its folder could not be made for the update: ${(made.stderr || '').split('\n').find(Boolean) ?? 'git refused it'}.` };
}

/** Brings the copy's branch up to the project's branch, and runs the checks in the copy. Returns why it stopped, if it did. */
type UpdateOutcome = { ok: true; note?: string } | { ok: false; hold: HoldKind; reason: string; cleanup: () => void; failure?: { command: string; lines: string[] }; pending?: string };

async function updateCopy(root: string, item: QueueItem, from: string, deps: QueueDeps): Promise<UpdateOutcome> {
  const folder = updateFolder(root, item.sessionId, item.branch);
  if ('problem' in folder) return { ok: false, hold: 'other', reason: `${folder.problem} Nothing was merged.`, cleanup: () => undefined };
  const cleanup = () => {
    if (folder.madeHere && !operationIn(folder.dir)) removeWorktree(root, `queue-${copyIdFor(item.sessionId)}`);
  };
  const dir = folder.dir;
  if (gitIn(dir, ['status', '--porcelain', '--untracked-files=no']).stdout?.trim()) {
    cleanup();
    return { ok: false, hold: 'other', reason: `${item.branch} has unsaved changes in its own folder, so it was not updated. Save or undo them, then retry.`, cleanup: () => undefined };
  }
  // A copy already holding the project's latest commit needs no merge.
  if (gitIn(dir, ['merge-base', '--is-ancestor', from, item.branch]).status !== 0) {
    const named = ['user.name', 'user.email'].every((key) => (gitIn(dir, ['config', '--get', key]).stdout ?? '').trim().length > 0);
    const identity = named ? [] : ['-c', 'user.name=Codoptic', '-c', 'user.email=run@codoptic.invalid'];
    const merged = gitIn(dir, [...identity, 'merge', '--no-edit', '--no-ff', '-m', `Bring ${from} into ${item.branch}`, from]);
    if (merged.status !== 0) {
      const conflicts = unmergedPaths(dir);
      if (conflicts.length) return { ok: false, hold: 'conflict', reason: `Bringing ${from} into ${item.branch} conflicts in ${conflicts.join(', ')}. Open the conflict screen to settle them, let the agent fix them, or skip this copy. The queue goes on with the others.`, cleanup: () => undefined };
      gitIn(dir, ['merge', '--abort']);
      cleanup();
      return { ok: false, hold: 'other', reason: `${from} could not be brought into ${item.branch}: ${(merged.stderr || '').split('\n').find(Boolean) ?? 'git refused it'}. Nothing was merged.`, cleanup: () => undefined };
    }
  }
  const changed = (gitIn(dir, ['diff', '--name-only', `${from}...${item.branch}`]).stdout ?? '').split('\n').filter(Boolean);
  // The person chose to merge anyway (asked once): the update above still happened, the checks do not run.
  if (item.skipChecks) {
    cleanup();
    return { ok: true, note: 'Merged without running the checks, as you asked.' };
  }
  const controller = new AbortController();
  stops.set(root, controller);
  progress.set(root, { title: item.title });
  let checked: CheckOutcome;
  try {
    checked = await deps.checks(dir, changed, { root, approved: item.approved ?? [], signal: controller.signal, onStart: (command) => progress.set(root, { title: item.title, command }) });
  } finally {
    stops.delete(root);
    progress.delete(root);
  }
  const none = () => undefined;
  switch (checked.status) {
    case 'passed':
    case 'none':
    case 'preexisting':
      cleanup();
      return { ok: true, note: checked.note };
    case 'needs_approval':
      return { ok: false, hold: 'approval', reason: `Needs your OK to run ${checked.command}. Nothing was run. Run it to let the queue check this copy.`, pending: checked.command, cleanup: none };
    case 'failed':
      return { ok: false, hold: 'checks', reason: `${checked.note} The last lines are below. Retry after you have fixed it, let the agent fix it, or merge anyway.`, failure: { command: checked.command, lines: checked.lines }, cleanup: none };
    case 'timed_out':
      return { ok: false, hold: 'checks', reason: `${checked.command} ran longer than 5 minutes, so it was stopped. Retry, or merge anyway.`, cleanup: none };
    case 'stopped':
      return { ok: false, hold: 'other', reason: 'The checks were stopped before they finished. Retry to run them again.', cleanup: none };
  }
}

/** One copy: depends-on check, in-use check, update, checks, merge. Sets the item's new status. */
async function mergeOne(root: string, item: QueueItem, state: QueueState, deps: QueueDeps): Promise<QueueItem> {
  const now = Date.now();
  const record = copyRecordFor(root, item.sessionId);
  const hold = (kind: HoldKind, reason: string): QueueItem => ({ ...item, status: 'held', hold: kind, reason, updatedAt: Date.now() });
  if (!record || !record.from) return hold('missing', `${item.branch} has no record of the branch it started from, so it cannot be merged. Skip it, or merge it by hand.`);
  // A copy stacked on another waits for that one, and the queue goes on with the rest.
  if (record.onto && state.items.some((other) => other.branch === record.onto && other.status !== 'merged')) {
    return hold('dependency', `${item.branch} is stacked on ${record.onto}, which is not merged yet. It waits for that copy.`);
  }
  if (await deps.inUse(root, item.sessionId)) return hold('in_use', 'A run is still working in this copy. Try again when it has finished.');
  const updated = await updateCopy(root, item, record.from, deps);
  if (!updated.ok) return { ...hold(updated.hold, updated.reason), failure: updated.failure, pending: updated.pending };
  const merged = mergeSessionCopy(root, item.sessionId, { keepOnConflict: true });
  if (merged.ok) return { ...item, status: 'merged', hold: undefined, reason: `Merged into ${merged.into}.`, checkNote: updated.note, failure: undefined, pending: undefined, updatedAt: now };
  if (merged.open) return hold('conflict', `These files conflict with ${record.from}: ${(merged.conflicts ?? []).join(', ')}. Open the conflict screen to settle them, let the agent fix them, or skip this copy. The queue goes on with the others.`);
  return hold('other', `${merged.reason} The copy is held; retry it after you have fixed this, or skip it.`);
}

/**
 * Runs the queue: `next` merges the first waiting copy, `all` goes through every waiting copy in order. Refuses while a run is
 * already going in this project, while the queue is paused, while a merge is open in the project folder, and while the person
 * has uncommitted work there (then it changes nothing and says so).
 */
export async function runQueue(root: string, mode: 'next' | 'all', deps: QueueDeps = defaultQueueDeps): Promise<QueueRun> {
  if (running.has(root)) return { ok: false, reason: 'The queue is already running in this project. Wait for it to finish.' };
  if (operationIn(root)) return { ok: false, reason: 'A merge or rebase is unfinished in your project folder. Settle it first, then run the queue.' };
  running.add(root);
  try {
    const state = readQueue(root);
    if (state.paused) return { ok: false, reason: 'The queue is paused. Resume it to go on.' };
    const merged: string[] = [];
    const held: string[] = [];
    const waiting = state.items.filter((item) => item.status === 'waiting');
    const plan = mode === 'next' ? waiting.slice(0, 1) : waiting;
    for (const item of plan) {
      const dirty = uncommittedInProject(root);
      if (dirty.length) {
        state.waitingFor = `Your project folder has uncommitted changes in ${dirty.slice(0, 6).join(', ')}.`;
        writeQueue(root, state);
        return { ok: true, merged, held, waitingFor: state.waitingFor };
      }
      state.waitingFor = undefined;
      const at = state.items.findIndex((entry) => entry.id === item.id);
      state.items[at] = { ...item, status: 'running', updatedAt: Date.now() };
      writeQueue(root, state);
      const after = await mergeOne(root, item, state, deps);
      state.items[at] = after;
      writeQueue(root, state);
      (after.status === 'merged' ? merged : held).push(after.branch);
    }
    return { ok: true, merged, held };
  } finally {
    running.delete(root);
  }
}
