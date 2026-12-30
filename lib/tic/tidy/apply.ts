/**
 * Runs an approved tidy plan, finishes an interrupted one, and puts things back. Nothing is deleted or overwritten: a file
 * moves by taking a new name (a hard link, or a copy where links are not allowed), then the old name is removed. Taking a
 * name that already exists fails, so an existing file is never replaced.
 */
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, rename, rmdir, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { appendEntry, newRunId, lastRunId, linkPlanToRun, loadPlan, readEntries, readMeta, runOfPlan, setLastRun, writeMeta, type JournalEntry, type RunMeta } from './journal';
import { RECENT_MS, type Plan, type PlannedMove, type Skipped } from './plan';
import { walkSubtree } from './folders';

/** How long the person may take a tidy-up back. */
export const UNDO_DAYS = 30;
const DAY = 86_400_000;
/** Codes for "links are not allowed here": the new name is made by copying instead. */
const NO_LINK = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

export interface ApplyHooks {
  now?: number;
  /** Called after each step is written as done. Tests use it to stop in the middle. */
  afterStep?: (done: number) => void;
  /** Called between the new name appearing and the old one going. Tests use it to stop in the middle of one step. */
  afterLink?: (index: number) => void;
}

export interface ApplyReport {
  runId: string;
  /** Files moved or renamed by this call, including steps finished from an interrupted run. */
  moved: number;
  skipped: Skipped[];
}

export interface UndoReport {
  runId: string;
  restored: number;
  kept: Skipped[];
}

const exists = (file: string) => lstat(file).then(() => true, () => false);
const sameAs = (info: { size: number; mtimeMs: number }, size: number, mtimeMs: number) => info.size === size && info.mtimeMs === mtimeMs;

/** Gives a file a second name. Fails, and changes nothing, when the name is taken. */
async function addName(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!NO_LINK.has(code)) throw error;
    const before = await lstat(from);
    await copyFile(from, to, constants.COPYFILE_EXCL);
    await utimes(to, before.atime, before.mtime);
    const copied = await lstat(to);
    if (copied.size !== before.size) {
      await unlink(to).catch(() => undefined);
      throw new Error('The copy did not match the file, so the original was kept.');
    }
  }
}

/** Folders needed for a destination, made as they are needed. Returns the ones made, so an undo can remove them again. */
async function makeFolders(root: string, relativeDir: string): Promise<string[]> {
  const made: string[] = [];
  if (relativeDir === '.' || relativeDir === '') return made;
  let current = '';
  for (const part of relativeDir.split('/')) {
    current = current ? `${current}/${part}` : part;
    try {
      await mkdir(path.join(root, current));
      made.push(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  return made;
}

/** Why a planned move must not happen now, in the person's words; undefined when it may. */
async function refusal(src: string, dst: string, move: PlannedMove, now: number): Promise<string | undefined> {
  const info = await lstat(src).catch(() => null);
  if (!info) return 'Gone since the plan, so not moved.';
  if (move.isDir) {
    if (!info.isDirectory()) return 'No longer a folder, so left as it is.';
    if ((await walkSubtree(src)).digest !== move.digest) return 'Changed since the plan, so left as it is. Plan again to move it.';
    if (await exists(dst)) return 'A file with that name is now in the folder, so it stays where it is.';
    return undefined;
  }
  if (!info.isFile() || info.isSymbolicLink()) return 'No longer a plain file, so left as it is.';
  if (!sameAs(info, move.size, move.mtimeMs)) return 'Changed since the plan, so left as it is. Plan again to move it.';
  if (now - info.mtimeMs < RECENT_MS) return 'Changed in the last minute, so left for now.';
  if (await exists(dst)) return 'A file with that name is now in the folder, so it stays where it is.';
  return undefined;
}

/** The steps of a plan in the order they run: the moves, then the duplicates. */
const stepsOf = (plan: Plan): PlannedMove[] => [...plan.moves, ...plan.duplicates];

/** Each step once, in order. `finished` lists the steps already done or skipped by an earlier call. */
async function runSteps(runId: string, plan: Plan, finished: Set<number>, hooks: ApplyHooks): Promise<number> {
  const now = hooks.now ?? Date.now();
  let moved = 0;
  for (const [index, move] of stepsOf(plan).entries()) {
    if (finished.has(index)) continue;
    const src = path.join(plan.root, move.from);
    const dst = move.toAbsolute ?? path.join(plan.root, move.to);
    const why = await refusal(src, dst, move, now);
    if (why) {
      await appendEntry(runId, { t: 'skip', i: index, name: move.from, why });
      continue;
    }
    const made = move.toAbsolute ? [] : await makeFolders(plan.root, path.dirname(move.to));
    if (move.toAbsolute) await mkdir(path.dirname(move.toAbsolute), { recursive: true });
    // The step is written before it happens, so a crash after this line is found and finished later.
    await appendEntry(runId, { t: 'intent', i: index, from: move.from, to: move.to, size: move.size, mtimeMs: move.mtimeMs, made, ...(move.isDir ? { isDir: true, digest: move.digest } : {}), ...(move.toAbsolute ? { toAbsolute: move.toAbsolute } : {}) });
    try {
      if (move.isDir) await rename(src, dst);
      else await addName(src, dst);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: 'A file with that name is now in the folder, so it stays where it is.' });
      continue;
    }
    if (!move.isDir) {
      hooks.afterLink?.(index);
      await unlink(src);
    }
    await appendEntry(runId, { t: 'done', i: index });
    moved += 1;
    hooks.afterStep?.(moved);
  }
  return moved;
}

/** Finishes steps that a crash left half done: the new name without the old one, or a step never reached. */
async function finishInterrupted(runId: string, plan: Plan, entries: JournalEntry[]): Promise<number> {
  const steps = stepsOf(plan);
  const settled = new Set(entries.filter((entry) => entry.t === 'done' || entry.t === 'skip').map((entry) => entry.i));
  let finished = 0;
  for (const entry of entries) {
    if (entry.t !== 'intent' || settled.has(entry.i)) continue;
    const src = path.join(plan.root, entry.from);
    const dst = entry.toAbsolute ?? path.join(plan.root, entry.to);
    const srcInfo = await lstat(src).catch(() => null);
    const dstInfo = await lstat(dst).catch(() => null);
    if (entry.isDir) {
      // A folder moves in one step, so it is either at the old name or the new one.
      const digestOk = dstInfo?.isDirectory() && (await walkSubtree(dst)).digest === entry.digest;
      if (!srcInfo && digestOk) await appendEntry(runId, { t: 'done', i: entry.i });
      else if (srcInfo && !dstInfo && (await walkSubtree(src)).digest === entry.digest) {
        await rename(src, dst);
        await appendEntry(runId, { t: 'done', i: entry.i });
      } else await appendEntry(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed or gone during an interrupted run, so left as it is.' });
      finished += 1;
      continue;
    }
    const srcMatches = srcInfo !== null && sameAs(srcInfo, entry.size, entry.mtimeMs);
    const dstMatches = dstInfo !== null && sameAs(dstInfo, entry.size, entry.mtimeMs);
    if (!srcInfo && dstMatches) {
      await appendEntry(runId, { t: 'done', i: entry.i });
    } else if (srcMatches && !dstInfo) {
      // The step never reached the new name: it is made now.
      await addName(src, dst);
      await unlink(src);
      await appendEntry(runId, { t: 'done', i: entry.i });
    } else if (srcMatches && dstMatches) {
      // Both names hold the same file: the copy is complete, so the old name goes.
      await unlink(src);
      await appendEntry(runId, { t: 'done', i: entry.i });
    } else {
      await appendEntry(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed or gone during an interrupted run, so left as it is.' });
    }
    finished += 1;
  }
  return finished;
}

/** What the journal says about the run, as the person reads it. */
async function reportOf(runId: string, moved: number): Promise<ApplyReport> {
  const skipped = (await readEntries(runId)).flatMap((entry) => (entry.t === 'skip' ? [{ name: entry.name, why: entry.why }] : []));
  return { runId, moved, skipped };
}

async function setStatus(runId: string, status: RunMeta['status'], appliedAt?: number): Promise<void> {
  const meta = await readMeta(runId);
  if (!meta) return;
  await writeMeta({ ...meta, status, ...(appliedAt === undefined ? {} : { appliedAt }) });
}

/** Applies the plan the person said yes to. A plan already applied is not applied twice; an interrupted run is finished instead. */
export async function applyPlan(planId: string, hooks: ApplyHooks = {}): Promise<ApplyReport> {
  const existing = await runOfPlan(planId);
  if (existing) {
    const meta = await readMeta(existing);
    if (meta?.status === 'applying') return resumeRun(existing, hooks);
    throw new Error('This plan was already applied. Plan the folder again to tidy what is left.');
  }
  const plan = await loadPlan(planId);
  if (!plan) throw new Error('No tidy plan with that id.');
  const now = hooks.now ?? Date.now();
  const runId = newRunId(now);
  await writeMeta({ runId, planId, root: plan.root, status: 'applying', startedAt: now });
  await linkPlanToRun(planId, runId);
  await setLastRun(runId);
  const moved = await runSteps(runId, plan, new Set(), hooks);
  await setStatus(runId, 'applied', now);
  return reportOf(runId, moved);
}

/** Finishes an interrupted run: steps half done are completed or named, then the rest are applied. */
export async function resumeRun(runId: string, hooks: ApplyHooks = {}): Promise<ApplyReport> {
  const meta = await readMeta(runId);
  if (!meta) throw new Error('No tidy-up with that name.');
  const plan = await loadPlan(meta.planId);
  if (!plan) throw new Error('The plan for this tidy-up is gone, so it cannot be finished.');
  const repaired = await finishInterrupted(runId, plan, await readEntries(runId));
  const finished = new Set((await readEntries(runId)).filter((entry) => entry.t === 'done' || entry.t === 'skip').map((entry) => entry.i));
  const now = hooks.now ?? Date.now();
  const moved = await runSteps(runId, plan, finished, hooks);
  await setStatus(runId, 'applied', now);
  return reportOf(runId, moved + repaired);
}

/** Puts a run's files back. Each file is checked first; anything changed, taken or gone is left and named. */
export async function undoRun(runId: string | undefined, hooks: { now?: number } = {}): Promise<UndoReport> {
  const now = hooks.now ?? Date.now();
  const id = runId ?? (await lastRunId());
  if (!id) throw new Error('Nothing to put back.');
  const meta = await readMeta(id);
  if (!meta) throw new Error('Nothing to put back.');
  const started = meta.appliedAt ?? meta.startedAt;
  if (now - started > UNDO_DAYS * DAY) throw new Error(`Undo works for ${UNDO_DAYS} days, and this tidy-up is older than that.`);
  const plan = await loadPlan(meta.planId);
  if (!plan) throw new Error('The plan for this tidy-up is gone, so it cannot be put back.');

  if (meta.status === 'applying') await finishInterrupted(id, plan, await readEntries(id));
  const entries = await readEntries(id);
  const undone = new Set(entries.filter((entry) => entry.t === 'undone').map((entry) => entry.i));
  const finished = new Set(entries.filter((entry) => entry.t === 'done').map((entry) => entry.i));
  const intents = entries.filter((entry): entry is Extract<JournalEntry, { t: 'intent' }> => entry.t === 'intent' && finished.has(entry.i) && !undone.has(entry.i));
  const kept: Skipped[] = [];
  const madeFolders: string[] = [];
  let restored = 0;

  for (const entry of [...intents].reverse()) {
    const src = path.join(plan.root, entry.from);
    const dst = entry.toAbsolute ?? path.join(plan.root, entry.to);
    const info = await lstat(dst).catch(() => null);
    if (entry.isDir) {
      if (!info) kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
      else if ((await walkSubtree(dst)).digest !== entry.digest) kept.push({ name: entry.from, why: 'Changed since Tic moved it, so left where it is.' });
      else if (await exists(src)) kept.push({ name: entry.from, why: 'Something has taken its old place, so it stays where it is.' });
      else {
        await rename(dst, src);
        await appendEntry(id, { t: 'undone', i: entry.i });
        restored += 1;
        madeFolders.push(...entry.made);
      }
      continue;
    }
    if (!info) {
      kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
    } else if (!sameAs(info, entry.size, entry.mtimeMs)) {
      kept.push({ name: entry.from, why: 'Changed since Tic moved it, so left where it is.' });
    } else if (await exists(src)) {
      kept.push({ name: entry.from, why: 'Something has taken its old place, so it stays where it is.' });
    } else {
      await addName(dst, src);
      await unlink(dst);
      await appendEntry(id, { t: 'undone', i: entry.i });
      restored += 1;
      madeFolders.push(...entry.made);
    }
  }

  // Folders Tic made are removed only when they are empty now.
  for (const folder of [...new Set(madeFolders)].sort((a, b) => b.length - a.length)) {
    const contents = await readdir(path.join(plan.root, folder)).catch(() => null);
    if (contents?.length === 0) await rmdir(path.join(plan.root, folder)).catch(() => undefined);
  }

  await setStatus(id, kept.length === 0 ? 'undone' : 'partly-undone');
  return { runId: id, restored, kept };
}

/** The journal's state for a run, for the screens and the tests. */
export async function runStatus(runId: string): Promise<RunMeta | undefined> {
  return readMeta(runId);
}
