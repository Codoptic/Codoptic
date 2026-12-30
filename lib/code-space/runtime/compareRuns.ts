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
import { chooseTry, type Choice, type JudgeFn } from './tryChooser';
import { checksFor, confirmChecks, gatherEvidence, modelJudge, pointsOf, testCommandFor, type Gathered, type GatherInput, type Runnable } from './tryEvidence';

/**
 * The same task given to several models, or several tries of one model. Each try works in its own git worktree of the last
 * commit, so none sees or disturbs the others or the person's own files. Its result is kept on a branch. The person either
 * compares them and keeps one (choose: 'manual'), or lets the evidence choose (choose: 'auto', tryChooser.ts) and keeps the
 * winner when one passes. The kept result is applied to the working tree as uncommitted changes, like any other run's.
 */

export const MIN_TRIES = 2;
export const MAX_TRIES = 4;
/** Tries asked for when the person does not say. Each try is one run, so the comparison costs about this many runs. */
export const DEFAULT_TRIES = 3;
/** After a try passes and the others are still going, they get this long before they are stopped. */
export const EARLY_GRACE_MS = 3 * 60_000;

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

const RunnableSchema = z.object({ name: z.string().max(200), command: z.string().max(500), args: z.array(z.string().max(500)).max(20) });

const ChoiceSchema = z.object({
  winner: z.number().optional(),
  best: z.number().optional(),
  reason: z.string(),
  judged: z.enum(['consistent', 'ignored', 'not_asked']),
  ranking: z.array(z.object({ index: z.number(), passes: z.boolean(), reasons: z.array(z.string()) })),
  notes: z.array(z.string()).default([]),
  /** Set once a try was kept: by the evidence, or by the person clicking another one. */
  keptBy: z.enum(['automatic', 'you']).optional(),
  /** Why the winner could not be kept by itself, shown to the person. */
  keepProblem: z.string().optional(),
  at: z.number(),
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
  /** 'manual': the person keeps one. 'auto': the evidence chooses and keeps the winner, when one passes. */
  choose: z.enum(['manual', 'auto']).default('manual'),
  /** The project's own checks, as they were chosen when the comparison started. */
  checks: z.array(RunnableSchema).default([]),
  /** The reported fault's reproduction: a test that fails while the fault is there. */
  reproduce: RunnableSchema.optional(),
  /** The evidence and the decision, once the tries have finished. */
  choice: ChoiceSchema.optional(),
  /** The try the person kept, once one was applied. */
  kept: z.number().optional(),
  discarded: z.boolean().optional(),
  pid: z.number(),
});

export type ComparisonTry = z.infer<typeof TrySchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;
export type ComparisonChoice = z.infer<typeof ChoiceSchema>;
export type ComparisonMode = Comparison['choose'];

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
/** One stop per try, so that the others can be stopped when one passes. */
const tryStops = new Map<string, AbortController>();
const stopKey = (id: string, index: number) => `${id}:${index}`;

export interface ComparisonModel {
  providerId: AgentRuntimeRequest['providerId'];
  model: string;
  apiKey?: string;
  endpoint?: string;
}

type StartRun = (request: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void, signal: AbortSignal, comparisonId: string) => Promise<void>;
const startRun: StartRun = (request, emit, signal, comparisonId) => new AgentRuntime().run(request, emit, signal, { comparisonId });

/** How the choice is made. Everything is optional: the Runs page passes only what the person picked. */
export interface StartOptions {
  choose?: ComparisonMode;
  /** Checks to run on each copy. Default: the project's own test, typecheck and lint scripts. */
  checks?: Runnable[];
  reproduce?: Runnable;
  /** The judge for tries that are still equal. Default: the first model, asked with the order swapped. */
  judge?: JudgeFn;
  graceMs?: number;
  /** Replaces the evidence gathering. Tests only. */
  gather?: (comparison: Comparison) => Promise<Gathered>;
  /** Replaces the command runner used for checks and tests. Tests only. */
  run?: GatherInput['run'];
  /** Runs `fn` after `ms`: the grace period before early stop. Injected by tests; default is a real timer. */
  schedule?: (fn: () => void, ms: number) => void;
}

/** Judge and options kept in memory for this server's run. After a restart the choice runs without a judge. */
const liveOptions = new Map<string, StartOptions>();
const settling = new Set<string>();

/** Starts the tries and returns at once. `request` is the run request they share; each try sets its own model and folder. */
export async function startComparison(
  request: AgentRuntimeRequest,
  models: ComparisonModel[],
  maxMs: number,
  run: StartRun = startRun,
  options: StartOptions = {},
): Promise<{ comparison: Comparison; finished: Promise<void> }> {
  if (models.length < MIN_TRIES || models.length > MAX_TRIES) throw new Error(`Choose ${MIN_TRIES} to ${MAX_TRIES} models to compare.`);
  const root = request.projectRoot;
  const head = git(root, ['rev-parse', 'HEAD']);
  if (head.status !== 0) throw new Error('Comparing models needs a git repository with at least one commit: each model works in its own copy of the last commit.');
  const id = newRecordId();
  const now = Date.now();
  const choose = options.choose ?? 'manual';
  const comparison: Comparison = {
    version: 1, id, projectRoot: root, projectName: request.projectName,
    task: ([...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '').slice(0, 4_000),
    base: head.stdout.trim(), createdAt: now, updatedAt: now, pid: process.pid,
    choose,
    checks: choose === 'auto' ? (options.checks ?? checksFor(root)) : [],
    ...(options.reproduce && choose === 'auto' ? { reproduce: options.reproduce } : {}),
    tries: models.map((item, index) => ({ index, providerId: item.providerId, model: item.model, sessionId: `compare-${id}-${index}`, worktreeId: `compare-${id}-${index}`, state: 'queued', files: [], verified: false })),
  };
  await store.create(comparison);
  const abort = new AbortController();
  running.set(id, abort);
  const judge = options.judge ?? (choose === 'auto' && models[0] ? judgeFrom(models[0]) : undefined);
  liveOptions.set(id, { ...options, judge });
  // A model named more than once: each such try is told to take its own approach, so that the copies differ.
  const repeated = (model: string) => models.filter((item) => item.model === model).length > 1;
  const finished = Promise.all(
    models.map((model, index) => {
      const own = new AbortController();
      tryStops.set(stopKey(id, index), own);
      const variant = repeated(model.model) ? '\n\n(Another try is working on this task with the same model. Take a different approach from the obvious one, and say which you took.)' : '';
      return runTry(comparison, index, request, model, AbortSignal.any([abort.signal, AbortSignal.timeout(maxMs), own.signal]), run, variant);
    }),
  )
    .finally(() => {
      running.delete(id);
      for (const item of comparison.tries) tryStops.delete(stopKey(id, item.index));
    })
    .then(() => settle(id))
    .then(() => undefined);
  finished.catch((error: unknown) => console.error('[compare]', error instanceof Error ? error.message : error));
  return { comparison, finished };
}

/** The judge is a model among the tries, its own key, kept only in memory. */
function judgeFrom(model: ComparisonModel): JudgeFn {
  return modelJudge({ id: model.providerId, model: model.model, apiKey: model.apiKey ?? '', endpoint: model.endpoint });
}

/** "Best of several": the same task on several tries with the choice made by the evidence. For other parts to call. */
export function startBestOfTries(request: AgentRuntimeRequest, models: ComparisonModel[], maxMs: number, options: Omit<StartOptions, 'choose'> = {}) {
  return startComparison(request, models, maxMs, startRun, { ...options, choose: 'auto' });
}

const SLOT_WAIT_MS = 3_000;

async function runTry(comparison: Comparison, index: number, request: AgentRuntimeRequest, model: ComparisonModel, signal: AbortSignal, run: StartRun, variant = ''): Promise<void> {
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
  const messages = variant ? request.messages.map((message, position) => (position === request.messages.length - 1 ? { ...message, content: `${message.content}${variant}` } : message)) : request.messages;
  try {
    // Every run slot may be taken, by the other tries or by other runs. A refused run holds nothing, so it is asked again.
    while (!runId && !signal.aborted) {
      if (activeRunCount() < maxActiveRuns()) {
        failure = undefined;
        await run(
          { ...request, messages, projectRoot: made.path, sessionId: own.sessionId, providerId: model.providerId, model: model.model, apiKey: model.apiKey ?? '', endpoint: model.endpoint, goal: undefined, openTabs: [], mode: 'code' },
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
  if (comparison.choose === 'auto' && verified && !failure && files.length) scheduleStopOthers(id, index, liveOptions.get(id)?.graceMs ?? EARLY_GRACE_MS);
}

/**
 * A try passed its own checks: the others get a grace period. Then the checks are run again by the gatherer, on a copy of
 * the passing try's branch, and only when they all pass are the others that are still going stopped. The run's own word
 * alone never stops another try.
 */
function scheduleStopOthers(id: string, passedIndex: number, graceMs: number): void {
  const options = liveOptions.get(id) ?? {};
  const later = options.schedule ?? ((fn: () => void, ms: number) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
  });
  later(() => {
    void (async () => {
      const record = await loadComparison(id);
      const passed = record?.tries[passedIndex];
      if (!record || !passed?.branch) return;
      const confirmed = await confirmChecks({ root: record.projectRoot, id, index: passedIndex, branch: passed.branch, base: record.base, checks: record.checks, signal: AbortSignal.timeout(10 * 60_000), ...(options.run ? { run: options.run } : {}) });
      if (!confirmed) return;
      for (const item of record.tries) {
        if (item.index !== passedIndex && (item.state === 'queued' || item.state === 'working')) tryStops.get(stopKey(id, item.index))?.abort('passed-elsewhere');
      }
    })().catch(() => undefined);
  }, graceMs);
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

/**
 * Puts another try's result in place of the kept one: takes the kept changes back out, then applies the other. Refused, with
 * nothing changed, when the kept changes no longer come out cleanly (the person edited those files since).
 */
export async function switchTry(id: string, index: number): Promise<Comparison> {
  if (keeping.has(id)) throw new Error('A result of this comparison is already being kept.');
  keeping.add(id);
  try {
    const comparison = await loadComparison(id);
    if (!comparison) throw new Error('Unknown comparison.');
    if (comparison.kept === undefined) return await applyTry(id, index);
    if (comparison.kept === index) return comparison;
    const old = comparisonDiff(comparison, comparison.kept);
    const holder = `compare:${id}`;
    acquireWorkspaceLock(comparison.projectRoot, holder, { alone: true });
    try {
      const back = git(comparison.projectRoot, ['apply', '-R', '--whitespace=nowarn'], old);
      if (back.status !== 0) throw new Error('Nothing was changed: your files changed since the kept result was applied, so it cannot be taken back cleanly.');
      const next = comparisonDiff(comparison, index);
      if (!next) throw new Error('This result changed no files.');
      const applied = git(comparison.projectRoot, ['apply', '--whitespace=nowarn'], next);
      if (applied.status !== 0) {
        git(comparison.projectRoot, ['apply', '--whitespace=nowarn'], old);
        throw new Error(`Nothing was changed: the other result does not fit your files. The kept result is back in place. The other result is on branch ${comparison.tries[index]?.branch}.`);
      }
      return await update(id, (record) => {
        record.kept = index;
        if (record.choice) record.choice.keptBy = 'you';
      });
    } finally {
      releaseWorkspaceLock(comparison.projectRoot, holder);
    }
  } finally {
    keeping.delete(id);
  }
}

/**
 * Runs the choice once every try has finished, and keeps the winner when one passes. Works from saved results only, so a
 * restart that interrupted it starts it again from them. Nothing is kept when no try passes.
 */
export async function settle(id: string): Promise<void> {
  // Claimed before the first await: two calls at once must not both choose.
  if (settling.has(id) || running.has(id)) return;
  settling.add(id);
  try {
    await settleClaimed(id);
  } finally {
    settling.delete(id);
  }
}

async function settleClaimed(id: string): Promise<void> {
  const comparison = await loadComparison(id);
  if (!comparison || comparison.choose !== 'auto' || comparison.discarded || comparison.kept !== undefined) return;
  if (comparison.tries.some((item) => item.state === 'queued' || item.state === 'working')) return;
  // A choice that found no winner is final: nothing is kept by itself, and the person decides.
  if (comparison.choice && comparison.choice.winner === undefined) return;
  {
    let choice = comparison.choice;
    if (!choice) {
      const options = liveOptions.get(id) ?? {};
      const gathered = options.gather ? await options.gather(comparison) : await gatherFor(comparison, options);
      const decided: Choice = await chooseTry(gathered.tries, gathered.tests, { points: pointsOf(comparison.task), judge: options.judge });
      choice = { ...decided, notes: gathered.notes, at: Date.now() };
      await update(id, (record) => {
        record.choice = choice;
      });
    }
    if (choice.winner !== undefined && !choice.keepProblem) {
      try {
        await keepTry(id, choice.winner);
        await update(id, (record) => {
          if (record.choice) record.choice.keptBy = 'automatic';
        });
      } catch (error) {
        const problem = error instanceof Error ? error.message.split('\n')[0]!.slice(0, 600) : 'The winner could not be kept.';
        await update(id, (record) => {
          if (record.choice) record.choice.keepProblem = problem;
        });
      }
    }
  }
}

/** Starts again the choices a restart interrupted, from the saved results. Called by the run board. */
export async function resumeComparisons(): Promise<void> {
  for (const item of await listComparisons()) {
    const decided = item.choice && (item.choice.winner === undefined || item.choice.keepProblem !== undefined);
    if (item.choose === 'auto' && !item.discarded && item.kept === undefined && !decided) void settle(item.id).catch(() => undefined);
  }
}

async function gatherFor(comparison: Comparison, options: StartOptions): Promise<Gathered> {
  const tries = comparison.tries.map((item) => {
    let diff = '';
    try {
      diff = comparisonDiff(comparison, item.index);
    } catch {
      diff = '';
    }
    return {
      index: item.index,
      done: item.state === 'done',
      branch: item.branch,
      files: item.files.map((file) => file.path),
      changedLines: item.files.reduce((sum, file) => sum + file.added + file.removed, 0),
      verified: item.verified,
      diff,
    };
  });
  return gatherEvidence({
    root: comparison.projectRoot,
    id: comparison.id,
    base: comparison.base,
    task: comparison.task,
    tries,
    checks: comparison.checks,
    ...(comparison.reproduce ? { reproduce: comparison.reproduce } : {}),
    testCommand: testCommandFor(comparison.projectRoot),
    signal: AbortSignal.timeout(30 * 60_000),
    ...(options.run ? { run: options.run } : {}),
  });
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
