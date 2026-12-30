import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { safeReadTextFile } from './repoMap';
import { isAgentScratchPath } from './agentScratch';
import type { CodeAgentContext } from './tools/context';
import { changedByAnotherRun } from './workspaceLock';
import { noteWork, notYetTold, takesOut, type TakenOut } from './othersWork';

const execFileAsync = promisify(execFile);

/**
 * Changed files a command may have recorded at once (a generated tree, a fresh clone with no commit, is more). Modified tracked
 * files and new files each have this bound: past it the rest are not tracked, and the run is told how many.
 */
const MAX_TRACKED_PATHS = 400;

/**
 * Files a shell command changed, found with git, so they join the run's change record like an edit_file write.
 *
 * Re-bench sys3b: after three refused writes the model wrote services/images.js with `cat > file <<EOF`. The file was
 * missing from the ledger, so the reviewer, the checkpoint, the validation baseline and the list of changed files never
 * saw it. Now the dirty files are read before the command and git is asked again after it: what differs is recorded,
 * with the text from before the command (or from HEAD, for a file that was clean) as its before-state.
 */
export interface ShellSnapshot {
  /** Repository-relative prefix of the project root ('' at the top of the repository). */
  prefix: string;
  /** Changed files before the command, by project-relative path: their text, or null when missing, binary or too large. */
  dirty: Map<string, string | null>;
  /** The commit before the work, when what is committed during it counts too: another agent may commit what it did. */
  head?: string;
  /** Changed before the command but not read (past the bound): the command's own change to them cannot be told apart, so it is not recorded. */
  uncaptured: Set<string>;
}

const prefixes = new Map<string, string | null>();

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Project-relative paths git sees as changed or untracked under the root (ignored files are left out). `fresh` marks the
 * untracked (new) ones, so a bound can keep modified tracked files ahead of new ones.
 */
async function changedPaths(root: string, prefix: string): Promise<Array<{ file: string; fresh: boolean }> | null> {
  const stdout = await git(root, ['status', '--porcelain=v1', '-uall', '-z', '--', '.']);
  if (stdout === null) return null;
  const entries = stdout.split('\0').filter(Boolean);
  const paths: Array<{ file: string; fresh: boolean }> = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const status = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    if (repoPath.startsWith(prefix)) paths.push({ file: repoPath.slice(prefix.length), fresh: status === '??' });
    // A rename or copy is followed by its source path, which counts as changed too (it is gone).
    if (status.includes('R') || status.includes('C')) {
      const source = entries[index + 1];
      if (source?.startsWith(prefix)) paths.push({ file: source.slice(prefix.length), fresh: false });
      index += 1;
    }
  }
  return paths.filter((entry) => entry.file && !entry.file.endsWith('/'));
}

function tracked(file: string): boolean {
  return !isAgentScratchPath(file) && !file.startsWith('.agent/') && !file.startsWith('.codoptic');
}

/** Taken before a foreground command; null outside a git repository. */
export async function snapshotBeforeShell(ctx: CodeAgentContext, options: { commits?: boolean } = {}): Promise<ShellSnapshot | null> {
  // Where the project sits in its repository does not change during a run: asked once per root.
  let prefix = prefixes.get(ctx.root);
  if (prefix === undefined) {
    const asked = await git(ctx.root, ['rev-parse', '--show-prefix']);
    prefix = asked === null ? null : asked.trim();
    prefixes.set(ctx.root, prefix);
  }
  if (prefix === null) return null;
  const entries = await changedPaths(ctx.root, prefix);
  if (!entries) return null;
  const candidates = entries.filter((entry) => tracked(entry.file));
  const picked = [...candidates.filter((entry) => !entry.fresh).slice(0, MAX_TRACKED_PATHS), ...candidates.filter((entry) => entry.fresh).slice(0, MAX_TRACKED_PATHS)];
  const pickedSet = new Set(picked.map((entry) => entry.file));
  const uncaptured = new Set(candidates.map((entry) => entry.file).filter((file) => !pickedSet.has(file)));
  const dirty = new Map<string, string | null>();
  for (const { file } of picked) dirty.set(file, await safeReadTextFile(ctx.root, file));
  const head = options.commits ? (await git(ctx.root, ['rev-parse', '--verify', 'HEAD']))?.trim() : undefined;
  return { prefix, dirty, uncaptured, ...(head ? { head } : {}) };
}

async function exists(root: string, file: string): Promise<boolean> {
  return fs.stat(path.join(root, file)).then(() => true, () => false);
}

/** The committed text of a file that was clean before the command; null when it is not committed. */
async function committedText(root: string, prefix: string, file: string, at = 'HEAD'): Promise<string | null> {
  return git(root, ['show', `${at}:${prefix}${file}`]);
}

/**
 * Records in the ledger every file the command changed, and returns their paths. A file the ledger already holds keeps
 * its before-state from earlier in the run; one the command put back as it was at the start leaves the ledger. Binary and oversized files are left out, as the edit tools leave them.
 */
export async function recordShellChanges(ctx: CodeAgentContext, before: ShellSnapshot): Promise<{ changed: string[]; restored: string[]; keptForOthers: TakenOut[]; untracked: number; unseen: boolean }> {
  const after = await changedPaths(ctx.root, before.prefix);
  // Git could not say what changed, so the writes are unseen.
  if (!after) return { changed: [], restored: [], keptForOthers: [], untracked: 0, unseen: true };
  const committed = before.head ? ((await git(ctx.root, ['diff', '--name-only', '--no-renames', '-z', before.head, 'HEAD', '--', '.'])) ?? '').split('\0').filter((file) => file.startsWith(before.prefix)).map((file) => file.slice(before.prefix.length)) : [];
  // Modified tracked files first, then the files already dirty before the command, then new files: the bound below drops new files first.
  const all = new Set([...after.filter((entry) => !entry.fresh).map((entry) => entry.file), ...before.dirty.keys(), ...committed, ...after.map((entry) => entry.file)].filter((file) => file && tracked(file)));
  const usable = [...all].filter((file) => !before.uncaptured.has(file));
  const candidates = usable.slice(0, MAX_TRACKED_PATHS);
  // Paths that cannot be recorded: changed before the command but not read, or past the bound.
  const untracked = all.size - candidates.length;
  const recorded: string[] = [];
  const restored: string[] = [];
  const keptForOthers: TakenOut[] = [];
  for (const file of candidates) {
    const now = await safeReadTextFile(ctx.root, file);
    const present = now !== null || (await exists(ctx.root, file));
    // Binary, oversized or a secret: not something the ledger can hold.
    if (now === null && present) continue;
    const wasDirty = before.dirty.has(file);
    const previous = wasDirty ? before.dirty.get(file)! : await committedText(ctx.root, before.prefix, file, before.head);
    if (wasDirty && previous === null && present) continue;
    if ((now ?? null) === previous) continue;
    const existing = ctx.ledger.get(file);
    // Recorded already, by an earlier look at the same work.
    if (existing && before.head && existing.deleted === !present && existing.afterContent === (now ?? '')) continue;
    // Another conversation works in this folder too: its edit is not this command's, and undoing this run must not undo it.
    if (!existing && changedByAnotherRun(ctx.root, ctx.ledger, file, present ? now : null)) continue;
    // The command wiped another conversation's uncommitted work (a checkout, a stash, an rm). The text is put back, once.
    if (wasDirty && previous !== null) {
      const taken = notYetTold(ctx, takesOut(ctx, file, previous, now ?? ''));
      // Written again since it was looked at: that is someone at work, and is left alone.
      if (taken.length && (await safeReadTextFile(ctx.root, file)) === now) {
        await fs.mkdir(path.dirname(path.join(ctx.root, file)), { recursive: true });
        await fs.writeFile(path.join(ctx.root, file), previous, 'utf8');
        keptForOthers.push(...taken);
        continue;
      }
    }
    noteWork(ctx, file, previous ?? '', now ?? '');
    // Back to how it was when the run started: no longer a change of this run. Re-bench sys8: a build rewrote
    // client/package-lock.json and the agent restored it with git checkout, but the file stayed on the list of changes,
    // so a spec-only run was not treated as documentation and a code reviewer was sent to review it.
    if (existing && (existing.existedBefore ? present && now === existing.beforeContent : !present)) {
      ctx.ledger.delete(file);
      // Kept, so a later checkpoint restore that changes the file again can record it against its start (review finding).
      (ctx.restoredStarts ??= new Map()).set(file, { content: existing.beforeContent, existed: existing.existedBefore });
      ctx.editFailures.delete(file);
      ctx.syntaxDrafts?.delete(file);
      restored.push(file);
      await ctx.emitRuntime('file.updated', { path: file, source: 'shell', restored: true });
      continue;
    }
    ctx.ledger.set(file, {
      beforeContent: existing ? existing.beforeContent : previous ?? '',
      afterContent: now ?? '',
      deleted: !present,
      existedBefore: existing ? existing.existedBefore : previous !== null,
    });
    recorded.push(file);
    // The file holds new text, so an edit that failed on it earlier is moot, and a refused draft no longer applies
    // (sys3b: a SYNTAX_ERROR left by refused writes refused every completion after the shell wrote a file that parses).
    ctx.editFailures.delete(file);
    ctx.syntaxDrafts?.delete(file);
    await ctx.emitRuntime(!present ? 'file.deleted' : previous === null && !existing ? 'file.created' : 'file.updated', { path: file, source: 'shell' });
  }
  return { changed: recorded.sort(), restored: restored.sort(), keptForOthers, untracked, unseen: untracked > 0 };
}
