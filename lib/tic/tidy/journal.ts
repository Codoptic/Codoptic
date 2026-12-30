/**
 * What is kept on this Mac for a tidy-up: the plan the person said yes to, and a journal of each step written before the step
 * happens. The journal is append-only lines, so a crash leaves a readable trail that a later run can finish or undo.
 * Everything is under the Codoptic state folder (CODOPTIC_STATE_DIR moves it for tests).
 */
import { randomBytes } from 'node:crypto';
import { inTurn } from '../store';
import { appendFile, mkdir, open, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Plan } from './plan';

export type RunStatus = 'applying' | 'applied' | 'partly-undone' | 'undone';

export interface RunMeta {
  runId: string;
  planId: string;
  root: string;
  status: RunStatus;
  startedAt: number;
  /** Set when the run has finished applying. Undo counts its days from here. */
  appliedAt?: number;
}

export type JournalEntry =
  /** `ino` is the original's inode: a move keeps it, so undo finishes a step only for the file the plan saw. */
  | { t: 'intent'; i: number; from: string; to: string; size: number; mtimeMs: number; ino?: number; made: string[]; isDir?: boolean; digest?: string; toAbsolute?: string }
  /** The new name's size and time, once the step is done: undo compares with these, since a copy's time is kept only to the second. */
  | { t: 'done'; i: number; size?: number; mtimeMs?: number }
  | { t: 'skip'; i: number; name: string; why: string; code?: string }
  /** A temporary name a copy is made under, written before the copy starts. `original` is the file it copies from or to. */
  | { t: 'temp'; i: number; name: string; folder: string; original: string; target?: string }
  | { t: 'undone'; i: number };

export function tidyDir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'tic', 'tidy');
}

const PLAN_ID = /^[0-9a-f]{8}$/;
const RUN_ID = /^[0-9]{15}-[0-9a-f]{6}$/;
const plansDir = () => path.join(tidyDir(), 'plans');
const runsDir = () => path.join(tidyDir(), 'runs');

export const newPlanId = (): string => randomBytes(4).toString('hex');
export const newRunId = (now: number): string => `${String(now).padStart(15, '0')}-${randomBytes(3).toString('hex')}`;

async function ensure(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/** Writes a file all at once: a temporary name first, then a rename, so a crash never leaves half a file. */
async function writeWhole(file: string, content: string): Promise<void> {
  await ensure(path.dirname(file));
  const temp = `${file}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(temp, content);
  await rename(temp, file);
}

export async function savePlan(plan: Plan): Promise<void> {
  if (!PLAN_ID.test(plan.id)) throw new Error('The plan has no valid id.');
  await writeWhole(path.join(plansDir(), `${plan.id}.json`), JSON.stringify(plan));
}

export async function loadPlan(id: string): Promise<Plan | undefined> {
  if (!PLAN_ID.test(id)) return undefined;
  const text = await readFile(path.join(plansDir(), `${id}.json`), 'utf8').catch(() => undefined);
  return text === undefined ? undefined : (JSON.parse(text) as Plan);
}

/** The run that applied a plan, when one has. A plan is applied once; an interrupted run is finished, not started again. */
export async function runOfPlan(planId: string): Promise<string | undefined> {
  if (!PLAN_ID.test(planId)) return undefined;
  return readFile(path.join(plansDir(), `${planId}.run`), 'utf8').then((text) => text.trim(), () => undefined);
}

/**
 * Claims a plan for one run. The name is taken only if no run has it yet, so two starts at the same moment cannot both win.
 * Returns false when another run already holds the plan.
 */
export async function claimPlanForRun(planId: string, runId: string): Promise<boolean> {
  await ensure(plansDir());
  return writeFile(path.join(plansDir(), `${planId}.run`), runId, { flag: 'wx' }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') return false;
      throw error;
    },
  );
}

export async function writeMeta(meta: RunMeta): Promise<void> {
  if (!RUN_ID.test(meta.runId)) throw new Error('The run has no valid id.');
  await writeWhole(path.join(runsDir(), `${meta.runId}.meta.json`), JSON.stringify(meta));
}

export async function readMeta(runId: string): Promise<RunMeta | undefined> {
  if (!RUN_ID.test(runId)) return undefined;
  const text = await readFile(path.join(runsDir(), `${runId}.meta.json`), 'utf8').catch(() => undefined);
  return text === undefined ? undefined : (JSON.parse(text) as RunMeta);
}

/**
 * Adds one line. A crash can leave the last line cut short with no newline; a new line then starts on its own line first, so
 * the cut-off text is never glued to it and the new entry is not lost.
 */
export async function appendEntry(runId: string, entry: JournalEntry): Promise<void> {
  await ensure(runsDir());
  const file = path.join(runsDir(), `${runId}.jsonl`);
  const lead = (await endsWithNewline(file)) ? '' : '\n';
  await appendFile(file, `${lead}${JSON.stringify(entry)}\n`);
}

/** True when the file is empty or its last byte is a newline. */
async function endsWithNewline(file: string): Promise<boolean> {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return true;
  try {
    const { size } = await handle.stat();
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] === 10;
  } finally {
    await handle.close();
  }
}

export async function readEntries(runId: string): Promise<JournalEntry[]> {
  const text = await readFile(path.join(runsDir(), `${runId}.jsonl`), 'utf8').catch(() => '');
  const entries: JournalEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as JournalEntry);
    } catch {
      // A line cut short by a crash is the one step that did not get written: it is ignored, and its file is checked as it is.
    }
  }
  return entries;
}

/** One plan the person was shown, with the folder it is for. Plans from a keep-tidy watch are not listed here. */
export interface IndexedPlan {
  planId: string;
  root: string;
  madeAt: number;
}

const INDEX_KEEP = 50;
const INDEX_LOCK = 'tidy.plan-index';
const indexFile = () => path.join(tidyDir(), 'plan-index.json');

async function readIndex(): Promise<IndexedPlan[]> {
  const text = await readFile(indexFile(), 'utf8').catch(() => undefined);
  if (text === undefined) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is IndexedPlan => typeof item?.planId === 'string' && PLAN_ID.test(item.planId) && typeof item.root === 'string' && typeof item.madeAt === 'number');
  } catch {
    return [];
  }
}

/**
 * Lists a plan for its folder. A plan for the same folder that no run has applied yet is replaced, and returned, so the caller can
 * say so. Plans already applied stay listed as history, so a second Tidy up can say it is done.
 */
export function listPlanForFolder(planId: string, root: string, madeAt: number): Promise<IndexedPlan[]> {
  return inTurn(INDEX_LOCK, async () => {
    const replaced: IndexedPlan[] = [];
    const kept: IndexedPlan[] = [];
    for (const entry of await readIndex()) {
      if (entry.root === root && !(await runOfPlan(entry.planId))) replaced.push(entry);
      else kept.push(entry);
    }
    kept.push({ planId, root, madeAt });
    await writeWhole(indexFile(), JSON.stringify(kept.slice(-INDEX_KEEP)));
    return replaced;
  });
}

/**
 * Every plan listed, with whether a run has applied it. A run a restart cut off is still applying: it is open, so Finish can resume it.
 */
export async function indexedPlans(): Promise<{ entry: IndexedPlan; applied: boolean; cutOff: boolean }[]> {
  return Promise.all(
    (await readIndex()).map(async (entry) => {
      const runId = await runOfPlan(entry.planId);
      const cutOff = runId !== undefined && (await readMeta(runId))?.status === 'applying';
      return { entry, applied: runId !== undefined, cutOff };
    }),
  );
}

/** The plan most recently made that no run has applied, or undefined. Tests and the one-plan case use it; the buttons name a folder. */
export async function lastPlanId(): Promise<string | undefined> {
  const waiting = (await indexedPlans()).filter((item) => !item.applied || item.cutOff).sort((a, b) => b.entry.madeAt - a.entry.madeAt);
  return waiting[0]?.entry.planId;
}

/** The run most recently started, which is what "undo that" means when no run is named. */
export async function setLastRun(runId: string): Promise<void> {
  await writeWhole(path.join(tidyDir(), 'last.json'), JSON.stringify({ runId }));
}

export async function lastRunId(): Promise<string | undefined> {
  const text = await readFile(path.join(tidyDir(), 'last.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const { runId } = JSON.parse(text) as { runId?: unknown };
    return typeof runId === 'string' && RUN_ID.test(runId) ? runId : undefined;
  } catch {
    return undefined;
  }
}

/** Every run on this Mac, with its meta. Used at start-up to find a tidy-up a restart cut off. */
export async function allRuns(): Promise<RunMeta[]> {
  const names = await readdir(runsDir()).catch(() => [] as string[]);
  const metas = await Promise.all(names.filter((name) => name.endsWith('.meta.json')).map((name) => readMeta(name.replace(/\.meta\.json$/, ''))));
  return metas.filter((meta): meta is RunMeta => meta !== undefined);
}
