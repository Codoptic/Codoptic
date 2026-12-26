import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from './agentRuntime';
import { newRecordId, recordStore } from './recordStore';
import type { AgentRuntimeRequest } from './run/schemas';
import { activeRunCount, maxActiveRuns } from './runCapacity';
import { trackRun, untrackRun } from './runClients';
import { acquireWorkspaceLock, releaseWorkspaceLock } from './workspaceLock';
import { addWorktree, handOffWorktree, removeWorktree, worktreePath } from './worktreeManager';

/**
 * The same task given to several models at once. Each try works in its own git worktree of the last commit, so none sees
 * or disturbs the others or the person's own files. Its result is kept on a branch; the person compares them and keeps
 * one, which is applied to the working tree as uncommitted changes, like any other run's.
 */

export const MIN_TRIES = 2;
export const MAX_TRIES = 4;

const TrySchema = z.object({
  index: z.number(),
  providerId: z.string(),
  model: z.string(),
  sessionId: z.string(),
  worktreeId: z.string(),
  runId: z.string().optional(),
  state: z.enum(['queued', 'working', 'done', 'failed', 'stopped']),
  branch: z.string().optional(),
  files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number() })),
  /** The run's own checks passed after its last edit. */
  verified: z.boolean(),
  summary: z.string().optional(),
  error: z.string().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
});

const ComparisonSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  projectRoot: z.string(),
  projectName: z.string(),
  task: z.string(),
  /** The commit every try started from. */
  base: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  tries: z.array(TrySchema),
  /** The try the person kept, once one was applied. */
  kept: z.number().optional(),
  discarded: z.boolean().optional(),
  pid: z.number(),
});

export type ComparisonTry = z.infer<typeof TrySchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;

const git = (cwd: string, args: string[], input?: string) => spawnSync('git', args, { cwd, encoding: 'utf8', input, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

/** A try left running by a server that stopped has no run behind it any more. */
const store = recordStore<Comparison>('_comparisons', ComparisonSchema, (comparison) => ({
  ...comparison,
  tries: comparison.tries.map((item) => (item.state === 'queued' || item.state === 'working' ? { ...item, state: 'failed' as const, error: 'The server stopped before this try finished.' } : item)),
}));
export const loadComparison = store.load;
export const listComparisons = store.list;
const update = store.update;

const live = globalThis as typeof globalThis & { __codopticComparisons?: Map<string, AbortController> };
const running = (live.__codopticComparisons ??= new Map());

export interface ComparisonModel {
  providerId: AgentRuntimeRequest['providerId'];
  model: string;
  apiKey?: string;
  endpoint?: string;
}

type StartRun = (request: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void, signal: AbortSignal, comparisonId: string) => Promise<void>;
const startRun: StartRun = (request, emit, signal, comparisonId) => new AgentRuntime().run(request, emit, signal, { comparisonId });

/** Starts the tries and returns at once. `request` is the run request they share; each try sets its own model and folder. */
export async function startComparison(
  request: AgentRuntimeRequest,
  models: ComparisonModel[],
  maxMs: number,
  run: StartRun = startRun,
): Promise<{ comparison: Comparison; finished: Promise<void> }> {
  if (models.length < MIN_TRIES || models.length > MAX_TRIES) throw new Error(`Choose ${MIN_TRIES} to ${MAX_TRIES} models to compare.`);
  const root = request.projectRoot;
  const head = git(root, ['rev-parse', 'HEAD']);
  if (head.status !== 0) throw new Error('Comparing models needs a git repository with at least one commit: each model works in its own copy of the last commit.');
  const id = newRecordId();
  const now = Date.now();
  const comparison: Comparison = {
    version: 1, id, projectRoot: root, projectName: request.projectName,
    task: ([...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '').slice(0, 4_000),
    base: head.stdout.trim(), createdAt: now, updatedAt: now, pid: process.pid,
    tries: models.map((item, index) => ({ index, providerId: item.providerId, model: item.model, sessionId: `compare-${id}-${index}`, worktreeId: `compare-${id}-${index}`, state: 'queued', files: [], verified: false })),
  };
  await store.create(comparison);
  const abort = new AbortController();
  running.set(id, abort);
  const finished = Promise.all(models.map((model, index) => runTry(comparison, index, request, model, AbortSignal.any([abort.signal, AbortSignal.timeout(maxMs)]), run)))
    .then(() => undefined)
    .finally(() => running.delete(id));
  finished.catch((error: unknown) => console.error('[compare]', error instanceof Error ? error.message : error));
  return { comparison, finished };
}

const SLOT_WAIT_MS = 3_000;

async function runTry(comparison: Comparison, index: number, request: AgentRuntimeRequest, model: ComparisonModel, signal: AbortSignal, run: StartRun): Promise<void> {
  const { id, projectRoot: root } = comparison;
  const own = comparison.tries[index]!;
  const change = (edit: (item: ComparisonTry) => void) => update(id, (record) => edit(record.tries[index]!));
  let summary = '';
  let verified = false;
  let failure: string | undefined;
  let runId: string | undefined;
  let marked: Promise<unknown> = Promise.resolve();
  const made = addWorktree(root, own.worktreeId);
  if (!made.ok) {
    await change((item) => Object.assign(item, { state: 'failed', error: `Its working copy could not be made: ${made.output.trim().split('\n').at(-1) ?? 'git failed'}`, endedAt: Date.now() }));
    return;
  }
  try {
    // Every run slot may be taken, by the other tries or by other runs. A refused run holds nothing, so it is asked again.
    while (!runId && !signal.aborted) {
      if (activeRunCount() < maxActiveRuns()) {
        failure = undefined;
        await run(
          { ...request, projectRoot: made.path, sessionId: own.sessionId, providerId: model.providerId, model: model.model, apiKey: model.apiKey ?? '', endpoint: model.endpoint, goal: undefined, openTabs: [], mode: 'code' },
          (event) => {
            if (event.type === 'agent_error') failure = event.message;
            if (event.type !== 'structured_event') return;
            const { type, payload } = event.event;
            const fields = (payload ?? {}) as Record<string, unknown>;
            if (type === 'run.created' && event.event.runId) {
              runId = event.event.runId;
              trackRun(runId, { projectName: `${comparison.projectName} (${model.model || model.providerId})`, headless: false });
              marked = change((item) => Object.assign(item, { state: 'working', runId, startedAt: Date.now() })).catch(() => undefined);
            } else if (type === 'message.assistant.completed' && typeof fields.content === 'string') summary = fields.content;
            else if (type === 'run.completed') verified = fields.status === 'verified';
          },
          signal,
          id,
        );
        if (!runId && activeRunCount() < maxActiveRuns()) break;
      }
      if (!runId) await new Promise((resolve) => setTimeout(resolve, SLOT_WAIT_MS));
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    if (runId) untrackRun(runId);
    await marked;
  }
  // Whatever it managed is kept, also after a Stop or a failure: half an answer can still be the best one.
  const handoff = handOffWorktree(root, own.worktreeId, `codoptic/${own.worktreeId}`, `${comparison.task.split('\n')[0]} (${model.model || model.providerId})`);
  const files = handoff.branch ? changedLines(root, comparison.base, handoff.branch) : [];
  await change((item) =>
    Object.assign(item, {
      state: signal.aborted ? 'stopped' : failure ? 'failed' : 'done',
      endedAt: Date.now(), files, verified: verified && !failure,
      ...(handoff.branch ? { branch: handoff.branch } : {}),
      ...(summary ? { summary: summary.slice(0, 4_000) } : {}),
      ...(failure || handoff.problem ? { error: (failure ?? handoff.problem)!.slice(0, 600) } : {}),
    }),
  );
}

function changedLines(root: string, base: string, branch: string): ComparisonTry['files'] {
  // -z: a path is written as it is, whatever characters it holds. --no-renames: one path per entry.
  const listed = git(root, ['diff', '--numstat', '-z', '--no-renames', base, branch]);
  if (listed.status !== 0) return [];
  return listed.stdout.split('\0').filter(Boolean).flatMap((entry) => {
    const [added, removed, ...name] = entry.split('\t');
    return name.length ? [{ path: name.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }] : [];
  });
}

export function stopComparison(id: string): boolean {
  const abort = running.get(id);
  abort?.abort('user');
  return abort !== undefined;
}

/** One try's changes as a unified diff. */
export function comparisonDiff(comparison: Comparison, index: number): string {
  const branch = comparison.tries[index]?.branch;
  if (!branch) return '';
  const diff = git(comparison.projectRoot, ['diff', '--binary', comparison.base, branch]);
  if (diff.status !== 0) throw new Error('This result is no longer in the repository: its branch was deleted.');
  return diff.stdout;
}

const keeping = new Set<string>();

/** Applies one try's changes to the person's working tree, uncommitted. All or nothing: a change that does not fit applies none. */
export async function keepTry(id: string, index: number): Promise<Comparison> {
  // Two requests at once both read "nothing kept yet" and applied two models' changes.
  if (keeping.has(id)) throw new Error('A result of this comparison is already being kept.');
  keeping.add(id);
  try {
    return await applyTry(id, index);
  } finally {
    keeping.delete(id);
  }
}

async function applyTry(id: string, index: number): Promise<Comparison> {
  const comparison = await loadComparison(id);
  const chosen = comparison?.tries[index];
  if (!comparison || !chosen) throw new Error('Unknown comparison.');
  if (comparison.kept !== undefined) throw new Error('A result of this comparison was already kept.');
  const diff = comparisonDiff(comparison, index);
  if (!diff) throw new Error('This result changed no files.');
  const holder = `compare:${id}`;
  acquireWorkspaceLock(comparison.projectRoot, holder, { alone: true });
  try {
    const applied = git(comparison.projectRoot, ['apply', '--whitespace=nowarn'], diff);
    if (applied.status !== 0) {
      const reasons = applied.stderr.split('\n').filter((line) => line.startsWith('error:')).slice(0, 5).map((line) => line.slice(7));
      throw new Error(`Nothing was applied: your files changed since the comparison started (${reasons.join('; ') || 'git could not apply the changes'}). The result is on branch ${chosen.branch}, to merge by hand.`);
    }
    return await update(id, (record) => {
      record.kept = index;
    });
  } finally {
    releaseWorkspaceLock(comparison.projectRoot, holder);
  }
}

/** Deletes the branches this comparison made. Only on the person's word: a result that was not kept exists nowhere else. */
export async function discardComparison(id: string): Promise<Comparison> {
  if (running.has(id)) throw new Error('This comparison is still running. Stop it first.');
  const comparison = await loadComparison(id);
  if (!comparison) throw new Error('Unknown comparison.');
  const rescued = new Map<number, string>();
  for (const item of comparison.tries) {
    if (item.branch === `codoptic/${item.worktreeId}`) git(comparison.projectRoot, ['branch', '-D', item.branch]);
    else if (existsSync(worktreePath(comparison.projectRoot, item.worktreeId))) {
      // A working copy with no branch is one a stopped server left behind. Its work was never shown, so it is saved.
      const left = handOffWorktree(comparison.projectRoot, item.worktreeId, `codoptic/${item.worktreeId}`, `Unfinished work of ${item.model || item.providerId}`);
      if (left.branch) rescued.set(item.index, `Unsaved work from this interrupted try was kept on branch ${left.branch}.`);
      else if (left.problem) rescued.set(item.index, left.problem.slice(0, 600));
      if (left.problem) continue;
    }
    removeWorktree(comparison.projectRoot, item.worktreeId);
  }
  return update(id, (record) => {
    record.discarded = true;
    for (const item of record.tries) {
      delete item.branch;
      const note = rescued.get(item.index);
      if (note) item.error = note;
    }
  });
}
