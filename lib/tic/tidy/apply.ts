/**
 * Runs an approved tidy plan, finishes an interrupted one, and puts things back. Nothing is deleted or overwritten: a file
 * moves by taking a new name (a hard link, or a copy where links are not allowed), then the old name is removed. Taking a
 * name that already exists fails, so an existing file is never replaced. A step that cannot be done is undone where
 * needed, recorded as skipped with its reason, and the run goes on.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { appendEntry, newRunId, lastRunId, claimPlanForRun, loadPlan, readEntries, readMeta, runOfPlan, setLastRun, writeMeta, type JournalEntry, type RunMeta } from './journal';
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
  /** Tests: called after the check and just before the new name is taken. */
  beforeMove?: (index: number, dst: string) => Promise<void> | void;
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

/**
 * What a failure means, in plain words for the person. The code itself stays in the journal, not in the message.
 * A phrase with no full stop: the caller adds what became of the file, so the whole reads as one sentence.
 */
export function plainCause(code: string): string {
  if (code === 'EPERM' || code === 'EACCES') return 'It is locked or protected by macOS';
  if (code === 'EBUSY') return 'It is open in another app';
  if (code === 'EROFS' || code === 'ENOSPC') return 'The disk or folder would not take the change';
  if (code === 'ENOENT') return 'It has gone from the folder';
  return 'Something went wrong while moving it';
}
const sameAs = (info: Stamp, size: number, mtimeMs: number) => info.size === size && info.mtimeMs === mtimeMs;
const stampOf = (info: { size: number; mtimeMs: number }): Stamp => ({ size: info.size, mtimeMs: info.mtimeMs });

/** Gives a file a second name. Fails, and changes nothing, when the name is taken. */
/** A name this call created: its inode, so only that very file is ever taken back. */
type Owned = { ino: number };

const execFileAsync = promisify(execFile);

/** Tests only: called before each journal write, so a test can make one fail the way a full disk would. */
export const testHooks: { beforeJournalWrite?: () => void } = {};

/** Every journal line goes through here, so a failed write is the same for every step. */
async function write(runId: string, entry: JournalEntry): Promise<void> {
  testHooks.beforeJournalWrite?.();
  await appendEntry(runId, entry);
}

/** What a file looked like when it was last looked at: its inode, size and times. */
type Seen = { ino: number; size: number; mtimeMs: number; ctimeMs: number };
const seenOf = (info: { ino: number; size: number; mtimeMs: number; ctimeMs: number }): Seen => ({ ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs });

/**
 * The last look before an original is removed: true only when the name still holds the very file that was seen, unchanged.
 * A save during a long compare changes the modified and changed times, so it is caught here.
 */
async function unchanged(file: string, seen: Seen | undefined): Promise<boolean> {
  if (!seen) return false;
  const info = await lstat(file).catch(() => null);
  return !!info && info.ino === seen.ino && info.size === seen.size && info.mtimeMs === seen.mtimeMs && info.ctimeMs === seen.ctimeMs;
}

/**
 * The one way a file's name is removed on a failed or half-done step: only when the other name, `keep`, still exists and holds the
 * same bytes. Without that, the bytes could be left nowhere, so nothing is removed.
 */
async function removeOwnKeeping(name: string, owned: Owned, keep: string): Promise<boolean> {
  if (!(await sameContent(name, keep).catch(() => false))) return false;
  return removeOwn(name, owned);
}

/** Removes a name only when it is still the file this call created. Never removes anything else. */
async function removeOwn(file: string, owned: Owned): Promise<boolean> {
  const info = await lstat(file).catch(() => null);
  if (!info || info.ino !== owned.ino || !info.isFile()) return false;
  // A copy made by cp -p can carry the original's lock. The file is ours (same inode), so the lock comes off before it goes.
  if (process.platform === 'darwin') await execFileAsync('/usr/bin/chflags', ['nouchg', file]).catch(() => undefined);
  return unlink(file).then(() => true, () => false);
}

/**
 * Takes a new name for a file. A hard link is made where links are allowed; otherwise the bytes are copied into a file this
 * call opens with 'wx', which refuses to touch anything already there. `claim.owned` is set only once this call has created
 * the name, so a failure never takes back a file that someone else put there.
 */
async function addName(from: string, to: string, copyOnly: boolean, claim: { owned?: Owned }, temp: string): Promise<void> {
  try {
    if (copyOnly) throw Object.assign(new Error('links not used'), { code: 'EXDEV' });
    await link(from, to);
    claim.owned = { ino: (await lstat(to)).ino };
  } catch (error) {
    const code = codeOf(error);
    if (!NO_LINK.has(code)) throw error;
    await copyNamed(from, to, temp, claim);
  }
}

/**
 * Copies a file with `cp -p`, which keeps its permissions, dates and extended attributes (Finder tags, comments, resource forks).
 * The copy is made under a temporary name beside the destination, and that name is then taken with a hard link, which refuses to
 * replace anything. So a half copy never sits under the final name, and a name somebody else took is never overwritten.
 */
async function copyNamed(from: string, to: string, temp: string, claim: { owned?: Owned }): Promise<void> {
  const before = await lstat(from);
  let tempIno: number | undefined;
  let linked = false;
  try {
    try {
      await execFileAsync('/bin/cp', ['-p', from, temp]);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw Object.assign(new Error('The copy could not be made, so the original was kept.'), { code: codeOf(error) });
    }
    const made = await lstat(temp);
    tempIno = made.ino;
    if (made.size !== before.size) throw new Error('The copy did not match the file, so the original was kept.');
    await link(temp, to);
    linked = true;
    claim.owned = { ino: made.ino };
  } finally {
    if (tempIno !== undefined) await removeOwnKeeping(temp, { ino: tempIno }, linked ? to : from);
    if (!linked) claim.owned = undefined;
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

const TEMP_NAME = /^\.tic-copy-[0-9a-f]{12}$/;

/**
 * A temporary name for a copy, beside `dst`. It is written to the journal before the copy starts, so a crash mid-copy can be
 * cleaned up by that exact name later.
 */
async function tempFor(runId: string, index: number, dst: string, original: string): Promise<string> {
  const temp = path.join(path.dirname(dst), `.tic-copy-${randomBytes(6).toString('hex')}`);
  await write(runId, { t: 'temp', i: index, name: temp, folder: path.dirname(dst), original, target: dst });
  return temp;
}

/**
 * Removes a copy a crash left under its temporary name. Only the name the journal recorded is touched, and only in the folder it
 * recorded, and only while the original it was copied from or to still exists. A link to the final name is not harmed: the
 * final name keeps the file.
 */
async function removeLeftoverCopies(entries: JournalEntry[]): Promise<void> {
  for (const entry of entries) {
    if (entry.t !== 'temp') continue;
    if (path.dirname(entry.name) !== entry.folder || !TEMP_NAME.test(path.basename(entry.name))) continue;
    const leftover = await lstat(entry.name).catch(() => null);
    if (!leftover?.isFile()) continue;
    // The name it was copied from still exists: the leftover goes, as before.
    const original = await lstat(entry.original).catch(() => null);
    // The name it was copied to holds the same bytes: the move finished, so the leftover is a spare copy of that file.
    const target = entry.target ? await lstat(entry.target).catch(() => null) : null;
    const spare = target?.isFile() === true && (await sameContent(entry.target!, entry.name).catch(() => false));
    if (original?.isFile() || spare) await unlink(entry.name).catch(() => undefined);
  }
}

/** Each step once, in order. `finished` lists the steps already done or skipped by an earlier call. */
async function runSteps(runId: string, plan: Plan, finished: Set<number>, hooks: ApplyHooks): Promise<{ moved: number; trashFellBack: number }> {
  const now = hooks.now ?? Date.now();
  let moved = 0;
  let trashFellBack = 0;
  const movedTo = new Map(plan.moves.map((item) => [item.from, item.toAbsolute ?? path.join(plan.root, item.to)] as const));
  for (const [index, move] of stepsOf(plan).entries()) {
    if (finished.has(index)) continue;
    // A step that fails for any reason is recorded with its reason, and the run goes on with the next one.
    let intentWritten = false;
    // Folders this step made, so a failed step can remove the ones it left empty.
    let made: string[] = [];
    // A crash injected by a test hook propagates, as a process death would: it is not turned into a skip.
    let injected = false;
    // The new name of this step, once known, so that a failure can look at where the file really is.
    let landed = '';
    const hook = async (run: () => unknown) => {
      try {
        await run();
      } catch (error) {
        injected = true;
        throw error;
      }
    };
    try {
      if (hooks.stillWanted && !(await hooks.stillWanted())) {
        await write(runId, { t: 'skip', i: index, name: move.from, why: 'Stopped during the run, so left as it is.' });
        continue;
      }
      const src = path.join(plan.root, move.from);
      let toAbs = move.toAbsolute;
      let toRel = move.to;
      let dst = toAbs ?? path.join(plan.root, toRel);
      landed = dst;
      const why = await refusal(plan.root, src, dst, move, now, movedTo);
      if (why) {
        await write(runId, { t: 'skip', i: index, name: move.from, why });
        continue;
      }
      if (toAbs) {
        await mkdir(path.dirname(toAbs), { recursive: true }).catch(() => undefined);
      } else {
        made = await makeFolders(plan.root, path.dirname(toRel));
      }
      // The step is written before it happens, so a crash after this line is found and finished later.
      const srcIno = (await lstat(src).catch(() => null))?.ino;
      const intent = (): JournalEntry => ({ t: 'intent', i: index, from: move.from, to: toRel, size: move.size, mtimeMs: move.mtimeMs, ...(srcIno !== undefined ? { ino: srcIno } : {}), made, ...(move.isDir ? { isDir: true, digest: move.digest } : {}), ...(toAbs ? { toAbsolute: toAbs } : {}) });
      await write(runId, intent());
      intentWritten = true;
      await hook(() => hooks.beforeMove?.(index, dst));
      let attempt = await tryName(src, dst, move.isDir === true, hooks.copyOnly === true, move.isDir ? '' : await tempFor(runId, index, dst, src));
      if (!attempt.ok && toAbs && REFUSED.has(attempt.code)) {
        // The Mac's Trash refused Tic (no permission): the duplicate goes to _Duplicates instead, and the report says so.
        await dropFolders(plan.root, made);
        toAbs = undefined;
        toRel = `${DUPLICATES_FOLDER}/${await freeSpot(plan.root, path.basename(move.to))}`;
        dst = path.join(plan.root, toRel);
        landed = dst;
        made = await makeFolders(plan.root, DUPLICATES_FOLDER);
        await write(runId, intent());
        attempt = await tryName(src, dst, move.isDir === true, hooks.copyOnly === true, move.isDir ? '' : await tempFor(runId, index, dst, src));
        trashFellBack += 1;
      }
      if (!attempt.ok) {
        if (attempt.code === 'EEXIST') {
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: 'A file with that name is now in the folder, so it stays where it is.' });
        } else {
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: `${plainCause(attempt.code)}, so it stays where it is.`, code: attempt.code });
        }
        continue;
      }
      const own = attempt.owned;
      let stamp: Stamp | undefined;
      if (!move.isDir) {
        stamp = stampOf(await lstat(dst));
        const srcSeen = await lstat(src).then(seenOf, () => undefined);
        await hook(() => hooks.beforeCompare?.(index, dst));
        // The copy must match the original before the original goes. Only the copy Tic made is taken back, by its inode.
        const same = await sameContent(src, dst).catch(() => false);
        if (same && !(await unchanged(src, srcSeen))) {
          // The copy goes first, so the folder it sits in is empty when its folder is tidied.
          const undone = own ? await removeOwnKeeping(dst, own, src) : false;
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: undone ? 'Changed while it was being copied, so it stays where it is.' : 'Changed while it was being copied, and Tic could not take its copy back. Check the new file and delete it if it is not wanted.' });
          continue;
        }
        if (!same) {
          const undone = own ? await removeOwnKeeping(dst, own, src) : false;
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: undone ? 'The copy did not match the file, so the original was kept.' : 'The copy did not match the file, and Tic could not take the copy back. Check the new file and delete it if it is not wanted.' });
          continue;
        }
        await hook(() => hooks.afterLink?.(index));
        // The last look before the original goes: anything saved since the look above is kept, and the copy is taken back.
        if (!(await unchanged(src, srcSeen))) {
          const undone = own ? await removeOwnKeeping(dst, own, src) : false;
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: undone ? 'Changed while it was being copied, so it stays where it is.' : 'Changed while it was being copied, and Tic could not take its copy back. Check the new file and delete it if it is not wanted.' });
          continue;
        }
        try {
          if (!(await sameContent(dst, src).catch(() => false))) throw Object.assign(new Error('copy changed'), { code: 'CHANGED' });
          await unlink(src);
        } catch (error) {
          const undone = own ? await removeOwnKeeping(dst, own, src) : false;
          await dropFolders(plan.root, made);
          await write(runId, { t: 'skip', i: index, name: move.from, why: `${plainCause(codeOf(error))}, so ${undone ? 'the copy was taken back and the file stays where it is' : 'the file is in two places: check the new copy and delete it if it is not wanted'}.`, code: codeOf(error) });
          continue;
        }
      }
      await write(runId, { t: 'done', i: index, ...(stamp ? { size: stamp.size, mtimeMs: stamp.mtimeMs } : {}) });
      moved += 1;
      await hook(() => hooks.afterStep?.(moved));
    } catch (error) {
      if (injected) throw error;
      await dropFolders(plan.root, made).catch(() => undefined);
      const code = codeOf(error);
      if (intentWritten && !move.isDir) {
        // Look at both names before saying anything: the words must match where the file really is.
        const srcNow = await lstat(path.join(plan.root, move.from)).catch(() => null);
        const dstNow = await lstat(landed).catch(() => null);
        if (!srcNow && dstNow?.isFile()) {
          // The original is gone and the copy is whole: the move is done, so its record is written again. Undo reads only this record.
          try {
            await write(runId, { t: 'done', i: index, size: dstNow.size, mtimeMs: dstNow.mtimeMs });
            moved += 1;
            continue;
          } catch (again) {
            await write(runId, { t: 'skip', i: index, name: move.from, why: `The file is in its new place, but its record could not be saved, so undo may not put it back. ${plainCause(codeOf(again))}. Check the new place before you delete anything.`, code: codeOf(again) }).catch(() => undefined);
            continue;
          }
        }
        if (srcNow && dstNow?.isFile()) {
          await write(runId, { t: 'skip', i: index, name: move.from, why: `${plainCause(code)}, so it may be in two places: check both before you delete anything.`, code });
          continue;
        }
        if (srcNow) {
          await write(runId, { t: 'skip', i: index, name: move.from, why: `${plainCause(code)}, so it stays where it is.`, code });
          continue;
        }
      }
      // Once the new name was written, the file may be in two places: the reason says so, and nothing is removed.
      const why = intentWritten
        ? `${plainCause(code)}, so it may be in two places: check both before you delete anything.`
        : `${plainCause(code)}, so it stays where it is.`;
      await write(runId, { t: 'skip', i: index, name: move.from, why, code });
    }
  }
  return { moved, trashFellBack };
}

type Attempt = { ok: true; owned?: Owned } | { ok: false; code: string };

/**
 * Takes the new name. A folder's name is claimed first with mkdir, which fails if anything is there, so the rename can only
 * fill the empty folder Tic just made. A failed claim is undone only when this call made it.
 */
async function tryName(src: string, dst: string, isDir: boolean, copyOnly: boolean, temp: string): Promise<Attempt> {
  const claim: { owned?: Owned } = {};
  try {
    if (isDir) {
      await mkdir(dst);
      claim.owned = { ino: (await lstat(dst)).ino };
      try {
        await rename(src, dst);
      } catch (error) {
        await rmdir(dst).catch(() => undefined);
        throw error;
      }
    } else {
      await addName(src, dst, copyOnly, claim, temp);
    }
    return { ok: true, owned: claim.owned };
  } catch (error) {
    if (claim.owned && !isDir) await removeOwnKeeping(dst, claim.owned, src);
    return { ok: false, code: codeOf(error) };
  }
}

/** The last intent written for each step: a step that fell back to another place writes a second one, which is the one that counts. */
function latestIntents(entries: JournalEntry[]): Extract<JournalEntry, { t: 'intent' }>[] {
  const byStep = new Map<number, Extract<JournalEntry, { t: 'intent' }>>();
  for (const entry of entries) if (entry.t === 'intent') byStep.set(entry.i, entry);
  return [...byStep.values()];
}

const sameInode = (info: { ino: number }, entry: { ino?: number }): boolean => entry.ino === undefined || info.ino === entry.ino;

/**
 * True only for the file the plan saw at the new name: a move keeps its size, its exact modification time and its inode. A file of
 * the same size that the person saved later has a newer time and another inode, so it is left alone.
 */
export function isMovedFile(info: { isFile(): boolean; size: number; mtimeMs: number; ino: number }, entry: { size: number; mtimeMs: number; ino?: number }): boolean {
  return info.isFile() && info.size === entry.size && info.mtimeMs === entry.mtimeMs && sameInode(info, entry);
}

/**
 * Writes the done line again for a move whose line a crash cut off: the original is gone and the new name holds the file, so the
 * move finished. Only that is written; a step with its original still in place is left alone, since undo never moves a file forward.
 */
async function recordFinishedMoves(runId: string, plan: Plan, entries: JournalEntry[]): Promise<void> {
  const settled = new Set(entries.filter((entry) => entry.t === 'done' || entry.t === 'skip' || entry.t === 'undone').map((entry) => entry.i));
  for (const entry of latestIntents(entries)) {
    if (settled.has(entry.i)) continue;
    const src = path.join(plan.root, entry.from);
    const dst = entry.toAbsolute ?? path.join(plan.root, entry.to);
    if (await exists(src)) continue;
    const info = await lstat(dst).catch(() => null);
    if (!info) continue;
    if (entry.isDir) {
      if (info.isDirectory() && sameInode(info, entry) && (await walkSubtree(dst)).digest === entry.digest) await write(runId, { t: 'done', i: entry.i });
    } else if (isMovedFile(info, entry)) {
      await write(runId, { t: 'done', i: entry.i, size: info.size, mtimeMs: info.mtimeMs });
    }
  }
}

/** Finishes steps that a crash left half done: the new name without the old one, or a step never reached. */
async function finishInterrupted(runId: string, plan: Plan, entries: JournalEntry[]): Promise<number> {
  const steps = stepsOf(plan);
  const settled = new Set(entries.filter((entry) => entry.t === 'done' || entry.t === 'skip').map((entry) => entry.i));
  let finished = 0;
  for (const entry of latestIntents(entries)) {
    if (settled.has(entry.i)) continue;
    try {
    const src = path.join(plan.root, entry.from);
    const dst = entry.toAbsolute ?? path.join(plan.root, entry.to);
    const srcInfo = await lstat(src).catch(() => null);
    const dstInfo = await lstat(dst).catch(() => null);
    if (entry.isDir) {
      // A folder moves in one step, so it is either at the old name or the new one.
      const digestOk = dstInfo?.isDirectory() && (await walkSubtree(dst)).digest === entry.digest;
      if (!srcInfo && digestOk) await write(runId, { t: 'done', i: entry.i });
      else if (srcInfo && !dstInfo && (await walkSubtree(src)).digest === entry.digest) {
        const moved = await tryName(src, dst, true, false, '');
        if (moved.ok) await write(runId, { t: 'done', i: entry.i });
        else await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: `${plainCause(moved.code)}, so it stays where it is.`, code: moved.code });
      } else await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed or gone during an interrupted run, so left as it is.' });
      finished += 1;
      continue;
    }
    const srcMatches = srcInfo !== null && sameAs(srcInfo, entry.size, entry.mtimeMs);
    // A copy's time may differ from the original's, so a copy is judged by its size and its bytes when the original is still there.
    const dstMatches = dstInfo !== null && dstInfo.isFile() && dstInfo.size === entry.size && (srcInfo ? await sameContent(src, dst).catch(() => false) : false);
    // With the original gone, only the file the plan saw counts as finished: a same-size file saved since is not this step.
    if (!srcInfo && dstInfo !== null && isMovedFile(dstInfo, entry)) {
      await write(runId, { t: 'done', i: entry.i, size: dstInfo!.size, mtimeMs: dstInfo!.mtimeMs });
    } else if (srcMatches && !dstInfo) {
      // The step never reached the new name: it is made now.
      const made = await tryName(src, dst, false, false, await tempFor(runId, entry.i, dst, src));
      if (made.ok) {
        // The copy just made is compared with the original, and the original is looked at again right before it goes.
        const srcSeen = await lstat(src).then(seenOf, () => undefined);
        const copied = await sameContent(src, dst).catch(() => false);
        if (!copied || !(await unchanged(src, srcSeen))) {
          const undone = made.owned ? await removeOwnKeeping(dst, made.owned, src) : false;
          await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: undone ? 'Changed while it was being copied, so it stays where it is.' : 'Changed while it was being copied, and Tic could not take its copy back. Check the new file and delete it if it is not wanted.' });
        } else {
          const info = await lstat(dst);
          if (await unlink(src).then(() => true, () => false)) await write(runId, { t: 'done', i: entry.i, size: info.size, mtimeMs: info.mtimeMs });
          // The original could not go, so both names hold the file: recorded as it is, and nothing more is removed.
          else await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'The file is in two places: the copy is made, but the original could not be removed. Check the new copy and delete it if it is not wanted.' });
        }
      } else await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: `${plainCause(made.code)}, so it stays where it is.`, code: made.code });
    } else if (srcMatches && dstMatches) {
      // Both names hold the same file: the copy is complete, so the old name goes.
      if (!(await unchanged(src, srcInfo ? seenOf(srcInfo) : undefined))) {
        await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed during an interrupted run, so both names are left as they are: check them before you delete anything.' });
      } else if (await unlink(src).then(() => true, () => false)) await write(runId, { t: 'done', i: entry.i, size: dstInfo!.size, mtimeMs: dstInfo!.mtimeMs });
      else await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'The file is in two places: the copy is complete, but the original could not be removed. Check the new copy and delete it if it is not wanted.' });
    } else {
      await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: 'Changed or gone during an interrupted run, so left as it is.' });
    }
    finished += 1;
    } catch (error) {
      // An entry that cannot be read or finished is recorded with its reason; the others are still finished.
      await write(runId, { t: 'skip', i: entry.i, name: steps[entry.i]?.from ?? entry.from, why: `${plainCause(codeOf(error))}, so it stays where it is.`, code: codeOf(error) });
    }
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
  // The plan is claimed before anything else is written, so a second start at the same moment is refused, not run again.
  if (!(await claimPlanForRun(planId, runId))) throw new Error('This plan was already applied or is being applied. Plan the folder again to tidy what is left.');
  await writeMeta({ runId, planId, root: plan.root, status: 'applying', startedAt: now });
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
  await removeLeftoverCopies(await readEntries(runId));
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

  await removeLeftoverCopies(await readEntries(id));
  if (meta.status === 'applying') await finishInterrupted(id, plan, await readEntries(id));
  await recordFinishedMoves(id, plan, await readEntries(id));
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
    let copyOwned: Owned | undefined;
    try {
      if (entry.isDir) {
        if (!info) {
          kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
          // The folders Tic made for it are still removed when they are empty.
          madeFolders.push(...entry.made);
        } else if ((await walkSubtree(dst)).digest !== entry.digest) kept.push({ name: entry.from, why: 'Changed since Tic moved it, so left where it is.' });
        else if (await exists(src)) kept.push({ name: entry.from, why: 'Something has taken its old place, so it stays where it is.' });
        else {
          const made = await makeFolders(plan.root, path.dirname(entry.from));
          const back = await tryName(dst, src, true, false, '');
          if (!back.ok) throw Object.assign(new Error('folder'), { code: back.code });
          await write(id, { t: 'undone', i: entry.i });
          restored += 1;
          madeFolders.push(...entry.made, ...made);
        }
        continue;
      }
      if (!info) {
        // The name is empty and the old name holds the file: an earlier undo put it back but its journal line was lost.
        const back = await lstat(src).catch(() => null);
        if (back?.isFile() && sameAs(back, stamp.size, stamp.mtimeMs)) {
          await write(id, { t: 'undone', i: entry.i });
          restored += 1;
          madeFolders.push(...entry.made);
          continue;
        }
        kept.push({ name: entry.from, why: 'Gone from its new place, so it cannot go back.' });
        madeFolders.push(...entry.made);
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
      const back = await tryName(dst, src, false, false, await tempFor(id, entry.i, src, dst));
      if (!back.ok) throw Object.assign(new Error('copy'), { code: back.code });
      copyOwned = back.owned;
      // Looked at after the new name is made (which itself changes the inode's times), then again right before the moved file goes.
      const dstSeen = await lstat(dst).then(seenOf, () => undefined);
      if (!(await sameContent(dst, src).catch(() => false))) throw new Error('The copy did not match the file.');
      try {
        if (!(await unchanged(dst, dstSeen))) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
        await unlink(dst);
      } catch (error) {
        throw Object.assign(new Error('locked'), { code: codeOf(error), cleanup: true });
      }
      await write(id, { t: 'undone', i: entry.i });
      restored += 1;
      madeFolders.push(...entry.made, ...made);
    } catch (error) {
      const err = error as Error & { code?: string; cleanup?: boolean };
      // Our own new copy is taken back, so nothing is left in two places; the original stays where it is.
      if (copyOwned) await removeOwnKeeping(src, copyOwned, dst);
      // A file changed in the last check is named as changed, whichever step raised it: it is not a lock or a failure.
      const why = err.code === 'CHANGED' ? 'Changed since Tic moved it, so left where it is.' : err.cleanup ? `${plainCause(err.code ?? 'error')}, so the file stays where it is.` : `${plainCause(err.code ?? 'error')}, so it stays where it is.`;
      kept.push({ name: entry.from, why });
    }
  }

  // A folder a skipped step made is removed too, if it is empty now (its file was refused, or the person took it away).
  for (const entry of latestIntents(entries)) madeFolders.push(...entry.made);
  await dropFolders(plan.root, madeFolders);
  await setStatus(id, kept.length === 0 ? 'undone' : 'partly-undone');
  return { runId: id, restored, kept };
}

/** The journal's state for a run, for the screens and the tests. */
export async function runStatus(runId: string): Promise<RunMeta | undefined> {
  return readMeta(runId);
}
