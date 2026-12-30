/**
 * Runs an approved tidy plan, finishes an interrupted one, and puts things back. Nothing is deleted or overwritten: a file
 * moves by taking a new name (a hard link, or a copy where links are not allowed), then the old name is removed. Taking a
 * name that already exists fails, so an existing file is never replaced. A step that cannot be done is undone where
 * needed, recorded as skipped with its reason, and the run goes on.
 */
import { constants } from 'node:fs';
import { access, copyFile, link, lstat, mkdir, readdir, rename, rmdir, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { appendEntry, newRunId, lastRunId, linkPlanToRun, loadPlan, readEntries, readMeta, runOfPlan, setLastRun, writeMeta, type JournalEntry, type RunMeta } from './journal';
import { RECENT_MS, type Plan, type PlannedMove, type Skipped } from './plan';
import { walkSubtree } from './folders';
import { digestFile, sameContent } from './digest';
import { DUPLICATES_FOLDER } from './classify';

/** How long the person may take a tidy-up back. */
export const UNDO_DAYS = 30;
const DAY = 86_400_000;
/** Codes for "links are not allowed here": the new name is made by copying instead. */
const NO_LINK = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
/** Codes for "macOS refused this name": the Trash, or a locked file. */
const REFUSED = new Set(['EPERM', 'EACCES']);

export interface ApplyHooks {
  now?: number;
  /** Called after each step is written as done. Tests use it to stop in the middle. */
  afterStep?: (done: number) => void | Promise<void>;
  /** Called between the new name appearing and the old one going. Tests use it to stop in the middle of one step. */
  afterLink?: (index: number) => void | Promise<void>;
  /** Tests: make every move by copying, as a volume that does not allow links would. */
  copyOnly?: boolean;
  /** Checked before each step: a keep-tidy rule stopped during its run leaves the rest where they are. */
  stillWanted?: () => boolean | Promise<boolean>;
  /** Tests: called after the copy is made and before its bytes are compared with the original. */
  beforeCompare?: (index: number, dst: string) => Promise<void> | void;
}

export interface ApplyReport {
  runId: string;
  /** Files moved or renamed by this call, including steps finished from an interrupted run. */
  moved: number;
  skipped: Skipped[];
  /** Duplicates the Mac's Trash refused, which went to _Duplicates instead. */
  trashFellBack: number;
}

export interface UndoReport {
  runId: string;
  restored: number;
  kept: Skipped[];
}

type Stamp = { size: number; mtimeMs: number };
const exists = (file: string) => lstat(file).then(() => true, () => false);
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'error';
const sameAs = (info: Stamp, size: number, mtimeMs: number) => info.size === size && info.mtimeMs === mtimeMs;
const stampOf = (info: { size: number; mtimeMs: number }): Stamp => ({ size: info.size, mtimeMs: info.mtimeMs });

/** Gives a file a second name. Fails, and changes nothing, when the name is taken. */
async function addName(from: string, to: string, copyOnly = false): Promise<void> {
  try {
    if (copyOnly) throw Object.assign(new Error('links not used'), { code: 'EXDEV' });
    await link(from, to);
  } catch (error) {
    const code = codeOf(error);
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
      if (codeOf(error) !== 'EEXIST') throw error;
    }
  }
  return made;
}

/** Removes folders Tic made, only when they are empty now. */
async function dropFolders(root: string, made: string[]): Promise<void> {
  for (const folder of [...new Set(made)].sort((a, b) => b.length - a.length)) {
    const contents = await readdir(path.join(root, folder)).catch(() => null);
    if (contents?.length === 0) await rmdir(path.join(root, folder)).catch(() => undefined);
  }
}

/** Why a planned move must not happen now, in the person's words; undefined when it may. */
async function refusal(root: string, src: string, dst: string, move: PlannedMove, now: number, movedTo: Map<string, string>): Promise<string | undefined> {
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
  if (move.keptAs) {
    // A duplicate goes only while the copy kept in its place is still the same file.
    // The kept file may have moved already (moves run before duplicates): look where it is now, then where it was.
    const moved = movedTo.get(move.keptAs);
    const kept = moved && (await lstat(moved).catch(() => null))?.isFile() ? moved : path.join(root, move.keptAs);
    const keptInfo = await lstat(kept).catch(() => null);
    if (!keptInfo?.isFile()) return 'The file kept in its place is gone, so this copy stays where it is.';
    if (move.keptDigest && (await digestFile(kept)) !== move.keptDigest) return 'The file kept in its place has changed, so this copy stays where it is.';
  }
  if (await exists(dst)) return 'A file with that name is now in the folder, so it stays where it is.';
  return undefined;
}

/** A free name in a folder inside the one tidied, for a duplicate the Trash refused. */
async function freeSpot(root: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    if (!(await exists(path.join(root, DUPLICATES_FOLDER, candidate)))) return candidate;
  }
}

/** The steps of a plan in the order they run: the moves, then the duplicates. */
const stepsOf = (plan: Plan): PlannedMove[] => [...plan.moves, ...plan.duplicates];

/** Each step once, in order. `finished` lists the steps already done or skipped by an earlier call. */
async function runSteps(runId: string, plan: Plan, finished: Set<number>, hooks: ApplyHooks): Promise<{ moved: number; trashFellBack: number }> {
  const now = hooks.now ?? Date.now();
  let moved = 0;
  let trashFellBack = 0;
  const movedTo = new Map(plan.moves.map((item) => [item.from, item.toAbsolute ?? path.join(plan.root, item.to)] as const));
  for (const [index, move] of stepsOf(plan).entries()) {
    if (finished.has(index)) continue;
    if (hooks.stillWanted && !(await hooks.stillWanted())) {
      await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: 'Stopped during the run, so left as it is.' });
      continue;
    }
    const src = path.join(plan.root, move.from);
    let toAbs = move.toAbsolute;
    let toRel = move.to;
    let dst = toAbs ?? path.join(plan.root, toRel);
    const why = await refusal(plan.root, src, dst, move, now, movedTo);
    if (why) {
      await appendEntry(runId, { t: 'skip', i: index, name: move.from, why });
      continue;
    }
    let made: string[] = [];
    if (toAbs) {
      await mkdir(path.dirname(toAbs), { recursive: true }).catch(() => undefined);
    } else {
      made = await makeFolders(plan.root, path.dirname(toRel));
    }
    // The step is written before it happens, so a crash after this line is found and finished later.
    const intent = (): JournalEntry => ({ t: 'intent', i: index, from: move.from, to: toRel, size: move.size, mtimeMs: move.mtimeMs, made, ...(move.isDir ? { isDir: true, digest: move.digest } : {}), ...(toAbs ? { toAbsolute: toAbs } : {}) });
    await appendEntry(runId, intent());
    let attempt = await tryName(src, dst, move.isDir === true, hooks.copyOnly === true);
    if (!attempt.ok && toAbs && REFUSED.has(attempt.code)) {
      // The Mac's Trash refused Tic (no permission): the duplicate goes to _Duplicates instead, and the report says so.
      await dropFolders(plan.root, made);
      toAbs = undefined;
      toRel = `${DUPLICATES_FOLDER}/${await freeSpot(plan.root, path.basename(move.to))}`;
      dst = path.join(plan.root, toRel);
      made = await makeFolders(plan.root, DUPLICATES_FOLDER);
      await appendEntry(runId, intent());
      attempt = await tryName(src, dst, move.isDir === true, hooks.copyOnly === true);
      trashFellBack += 1;
    }
    if (!attempt.ok) {
      if (attempt.code === 'EEXIST') {
        await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: 'A file with that name is now in the folder, so it stays where it is.' });
      } else {
        await dropFolders(plan.root, made);
        await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: `macOS would not let Tic move it (${attempt.code}), so it stays where it is.` });
      }
      continue;
    }
    let stamp: Stamp | undefined;
    if (!move.isDir) {
      stamp = stampOf(await lstat(dst));
      await hooks.beforeCompare?.(index, dst);
      // The copy must match the original before the original goes.
      if (!(await sameContent(src, dst).catch(() => false))) {
        const undone = await unlink(dst).then(() => true, () => false);
        await dropFolders(plan.root, made);
        await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: undone ? 'The copy did not match the file, so the original was kept.' : 'The copy did not match the file, and Tic could not take the copy back. Check the new file and delete it if it is not wanted.' });
        continue;
      }
      await hooks.afterLink?.(index);
      try {
        await unlink(src);
      } catch (error) {
        const undone = await unlink(dst).then(() => true, () => false);
        await dropFolders(plan.root, made);
        await appendEntry(runId, { t: 'skip', i: index, name: move.from, why: `macOS would not let Tic remove the original (${codeOf(error)}), so ${undone ? 'the copy was taken back and the file stays where it is' : 'the file is in two places: check the new copy and delete it if it is not wanted'}.` });
        continue;
      }
    }
    await appendEntry(runId, { t: 'done', i: index, ...(stamp ? { size: stamp.size, mtimeMs: stamp.mtimeMs } : {}) });
    moved += 1;
    await hooks.afterStep?.(moved);
  }
  return { moved, trashFellBack };
}

async function tryName(src: string, dst: string, isDir: boolean, copyOnly = false): Promise<{ ok: true } | { ok: false; code: string }> {
  try {
    if (isDir) await rename(src, dst);
    else await addName(src, dst, copyOnly);
    return { ok: true };
  } catch (error) {
    if (!isDir) await unlink(dst).catch(() => undefined);
    return { ok: false, code: codeOf(error) };
  }
}

/** The last intent written for each step: a step that fell back to another place writes a second one, which is the one that counts. */
function latestIntents(entries: JournalEntry[]): Extract<JournalEntry, { t: 'intent' }>[] {
  const byStep = new Map<number, Extract<JournalEntry, { t: 'intent' }>>();
  for (const entry of entries) if (entry.t === 'intent') byStep.set(entry.i, entry);
  return [...byStep.values()];
}

/** Finishes steps that a crash left half done: the new name without the old one, or a step never reached. */
async function finishInterrupted(runId: string, plan: Plan, entries: JournalEntry[]): Promise<number> {
  const steps = stepsOf(plan);
  const settled = new Set(entries.filter((entry) => entry.t === 'done' || entry.t === 'skip').map((entry) => entry.i));
  let finished = 0;
  for (const entry of latestIntents(entries)) {
    if (settled.has(entry.i)) continue;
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
    // A copy's time may differ from the original's, so a copy is judged by its size and its bytes when the original is still there.
    const dstMatches = dstInfo !== null && dstInfo.isFile() && dstInfo.size === entry.size && (srcInfo ? await sameContent(src, dst).catch(() => false) : true);
    if (!srcInfo && dstMatches) {
      await appendEntry(runId, { t: 'done', i: entry.i, size: dstInfo!.size, mtimeMs: dstInfo!.mtimeMs });
    } else if (srcMatches && !dstInfo) {
      // The step never reached the new name: it is made now.
      const made = await tryName(src, dst, false);
      if (made.ok) {
        await unlink(src).catch(() => undefined);
        const info = await lstat(dst);
        await appendEntry(runId, { t: 'done', i: entry.i, size: info.size, mtimeMs: info.mtimeMs });
      } else await appendEntry(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: `macOS would not let Tic move it (${made.code}), so it stays where it is.` });
    } else if (srcMatches && dstMatches) {
      // Both names hold the same file: the copy is complete, so the old name goes.
      await unlink(src);
      await appendEntry(runId, { t: 'done', i: entry.i, size: dstInfo!.size, mtimeMs: dstInfo!.mtimeMs });
    } else {
      await appendEntry(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed or gone during an interrupted run, so left as it is.' });
    }
    finished += 1;
  }
  return finished;
}

/** What the journal says about the run, as the person reads it. */
async function reportOf(runId: string, moved: number, trashFellBack: number): Promise<ApplyReport> {
  const skipped = (await readEntries(runId)).flatMap((entry) => (entry.t === 'skip' ? [{ name: entry.name, why: entry.why }] : []));
  return { runId, moved, skipped, trashFellBack };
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
  const { moved, trashFellBack } = await runSteps(runId, plan, new Set(), hooks);
  await setStatus(runId, 'applied', now);
  return reportOf(runId, moved, trashFellBack);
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
  const { moved, trashFellBack } = await runSteps(runId, plan, finished, hooks);
  await setStatus(runId, 'applied', now);
  return reportOf(runId, moved + repaired, trashFellBack);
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
  const stamps = new Map(entries.flatMap((entry): [number, Stamp][] => (entry.t === 'done' && entry.size !== undefined && entry.mtimeMs !== undefined ? [[entry.i, { size: entry.size, mtimeMs: entry.mtimeMs }]] : [])));
  const intents = latestIntents(entries).filter((entry) => finished.has(entry.i) && !undone.has(entry.i));
  const kept: Skipped[] = [];
  const madeFolders: string[] = [];
  let restored = 0;

  for (const entry of [...intents].reverse()) {
    const src = path.join(plan.root, entry.from);
    const dst = entry.toAbsolute ?? path.join(plan.root, entry.to);
    const info = await lstat(dst).catch(() => null);
    const stamp = stamps.get(entry.i) ?? { size: entry.size, mtimeMs: entry.mtimeMs };
    let created = false;
    try {
      if (entry.isDir) {
        if (!info) kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
        else if ((await walkSubtree(dst)).digest !== entry.digest) kept.push({ name: entry.from, why: 'Changed since Tic moved it, so left where it is.' });
        else if (await exists(src)) kept.push({ name: entry.from, why: 'Something has taken its old place, so it stays where it is.' });
        else {
          const made = await makeFolders(plan.root, path.dirname(entry.from));
          await rename(dst, src);
          await appendEntry(id, { t: 'undone', i: entry.i });
          restored += 1;
          madeFolders.push(...entry.made, ...made);
        }
        continue;
      }
      if (!info) {
        kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
        continue;
      }
      if (!sameAs(info, stamp.size, stamp.mtimeMs)) {
        kept.push({ name: entry.from, why: 'Changed since Tic moved it, so left where it is.' });
        continue;
      }
      if (await exists(src)) {
        kept.push({ name: entry.from, why: 'Something has taken its old place, so it stays where it is.' });
        continue;
      }
      // The old folder may be gone: it is made again, and removed later if the undo leaves it empty.
      const made = await makeFolders(plan.root, path.dirname(entry.from));
      await addName(dst, src);
      created = true;
      if (!(await sameContent(dst, src).catch(() => false))) throw new Error('The copy did not match the file.');
      try {
        await unlink(dst);
      } catch (error) {
        throw Object.assign(new Error('locked'), { code: codeOf(error), cleanup: true });
      }
      await appendEntry(id, { t: 'undone', i: entry.i });
      restored += 1;
      madeFolders.push(...entry.made, ...made);
    } catch (error) {
      const err = error as Error & { code?: string; cleanup?: boolean };
      // Our own new copy is taken back, so nothing is left in two places; the original stays where it is.
      if (created) await unlink(src).catch(() => undefined);
      kept.push({ name: entry.from, why: err.cleanup ? `macOS would not let Tic remove the copy it made (${err.code}), so the file stays where it is.` : `Could not be put back (${err.code ?? err.message}), so it stays where it is.` });
    }
  }

  await dropFolders(plan.root, madeFolders);
  await setStatus(id, kept.length === 0 ? 'undone' : 'partly-undone');
  return { runId: id, restored, kept };
}

/** The journal's state for a run, for the screens and the tests. */
export async function runStatus(runId: string): Promise<RunMeta | undefined> {
  return readMeta(runId);
}
