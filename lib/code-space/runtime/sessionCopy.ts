import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AGENT_STATE_DIRS } from './localGitExclude';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { ignoredLeftBehind, isRepositoryTop, refusalLine, removeWorktree, worktreePath } from './worktreeManager';
import { activeProjectRoots } from './worktreeCleanup';
import { describeExcluded, planCommit, type ExcludedFile } from './commitSafety';

/**
 * A conversation's own copy of the project: a git worktree on one branch per conversation, so conversations in one project
 * never write the same files. Its runs save their changes on that branch; the copy folder goes when git holds nothing of it,
 * and the next run of the conversation puts it back on the same branch.
 */
export interface SessionCopy {
  /** The copy's folder, under the project's state folder. */
  path: string;
  branch: string;
  /** The commit this run started from (the branch's tip at the start of the run). */
  base: string;
  /** Folders the copy links to the project's (installed dependencies). Never committed. */
  links: string[];
  /** Files brought from the project (listed in its own config). */
  copied: string[];
}

export type SessionCopyStart =
  | { ok: true; copy: SessionCopy; mainRoot: string; notBrought: string[]; from?: string; onto?: string }
  | { ok: false; reason: string };

export interface SessionCopyEnd {
  branch: string;
  files: string[];
  /** Changed files left out of the save because they look like secrets; they stay in the folder and are named here. */
  excluded?: ExcludedFile[];
  /** The copy folder is gone; false when it holds work git does not keep, so it stays. */
  removed: boolean;
  problem?: string;
}

// No commit hooks on a save: the run can have written them, and this commit is made by Codoptic itself, outside the sandbox the
// run works in. A hook that refuses would also leave the work unsaved.
const SAVE_OPTIONS = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/** The person's own git identity, since these commits end up in their history. A stand-in only where none is set. */
function identityFor(dir: string): string[] {
  const set = (key: string) => gitIn(dir, ['config', '--get', key]).stdout.trim().length > 0;
  return set('user.name') && set('user.email') ? SAVE_OPTIONS : [...SAVE_OPTIONS, '-c', 'user.name=Codoptic', '-c', 'user.email=run@codoptic.invalid'];
}

/** The conversation's copy id: a readable part and a short hash, so two ids that differ only in punctuation do not share a copy. */
export function copyIdFor(sessionId: string): string {
  const readable = sessionId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40) || 'session';
  return `session-${readable}-${createHash('sha256').update(sessionId).digest('hex').slice(0, 8)}`;
}

/** The request in a few plain words, so a branch says what it holds. */
function branchWords(title: string): string {
  const words = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let name = '';
  for (const word of words) {
    const next = name ? `${name}-${word}` : word.slice(0, 40);
    if (next.length > 40) break;
    name = next;
  }
  return name;
}

/** The branch of a conversation's copy: what was asked and a short id, or the id alone when nothing in the request can name it. */
export function copyBranchFor(sessionId: string, title = ''): string {
  const words = branchWords(title);
  return `codoptic/${words ? `${words}-${createHash('sha256').update(sessionId).digest('hex').slice(0, 6)}` : copyIdFor(sessionId)}`;
}

/** What the project folder was on when the copy was first made: the branch a merge goes back into. */
interface CopyRecord {
  sessionId: string;
  branch: string;
  from?: string;
  /** The commit the copy was first made from, so a person can see what it starts from. */
  base?: string;
  /** The branch the copy was stacked on when it was made, when not the project's own last commit. */
  onto?: string;
  /** When its work was last merged. A run after that may have added more. */
  mergedAt?: number;
}

const recordFile = (root: string, sessionId: string) => projectStatePath(root, 'session-copies', `${copyIdFor(sessionId)}.json`);

function readRecord(root: string, sessionId: string): CopyRecord | undefined {
  try {
    return JSON.parse(readFileSync(recordFile(root, sessionId), 'utf8')) as CopyRecord;
  } catch {
    return undefined;
  }
}

function writeRecord(root: string, record: CopyRecord): void {
  const file = recordFile(root, record.sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(record), 'utf8');
}

/** One relative path inside the project: no absolute paths, no "..", no git folder. */
function safeRelative(entry: unknown): string | undefined {
  if (typeof entry !== 'string') return undefined;
  const clean = path.posix.normalize(entry.trim().replace(/\\/g, '/').replace(/\/+$/, ''));
  if (!clean || clean === '.' || clean.startsWith('/') || clean.split('/').includes('..') || clean === '.git' || clean.startsWith('.git/')) return undefined;
  return clean;
}

function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The entries the project asks for: `.codoptic/worktree.json` ({ link, copy }) and `.worktreeinclude` (one path a line). */
function listedEntries(root: string): { link: string[]; copy: string[] } {
  const link: string[] = [];
  const copy: string[] = [];
  try {
    const json = JSON.parse(readFileSync(path.join(root, '.codoptic', 'worktree.json'), 'utf8')) as { link?: unknown; copy?: unknown };
    for (const entry of Array.isArray(json.link) ? json.link : []) {
      const clean = safeRelative(entry);
      if (clean) link.push(clean);
    }
    for (const entry of Array.isArray(json.copy) ? json.copy : []) {
      const clean = safeRelative(entry);
      if (clean) copy.push(clean);
    }
  } catch {
    // No config, or it is not JSON: nothing is listed.
  }
  try {
    for (const line of readFileSync(path.join(root, '.worktreeinclude'), 'utf8').split('\n')) {
      if (line.trim().startsWith('#')) continue;
      const clean = safeRelative(line);
      if (!clean) continue;
      // A folder is linked and a file copied: the project's own listing names the entry, not the kind.
      (isDirectory(path.join(root, clean)) ? link : copy).push(clean);
    }
  } catch {
    // No include file.
  }
  return { link: [...new Set(link)], copy: [...new Set(copy)] };
}

/** The folders the project's submodules live in (from .gitmodules), as safe relative paths. */
function submodulePaths(root: string): string[] {
  try {
    const found = [...readFileSync(path.join(root, '.gitmodules'), 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)];
    return found.map((match) => safeRelative(match[1])).filter((name): name is string => Boolean(name));
  } catch {
    return [];
  }
}

/** True when git ignores the entry. Only ignored folders are linked, so a tracked one is never shadowed. */
function ignoredByGit(root: string, entry: string): boolean {
  return spawnSync('git', ['check-ignore', '-q', entry], { cwd: root }).status === 0;
}

/**
 * Brings what a copy needs and nothing more: the folders the project lists (linked, if git ignores them) and the files it
 * lists (copied). Entries already in the copy are left as they are. An environment file that is not listed is named back.
 */
export function bringEssentials(root: string, dest: string): { links: string[]; copied: string[]; notBrought: string[] } {
  const { link, copy } = listedEntries(root);
  // Installed packages: without them no test or build runs in the copy, so they are linked even when nothing is listed.
  if (!link.includes('node_modules') && isDirectory(path.join(root, 'node_modules')) && ignoredByGit(root, 'node_modules/')) link.push('node_modules');
  const links: string[] = [];
  const copied: string[] = [];
  const notBrought: string[] = [];
  for (const name of link) {
    if (existsSync(path.join(dest, name))) continue;
    if (!isDirectory(path.join(root, name)) || !ignoredByGit(root, `${name}/`)) {
      notBrought.push(`${name} (not an ignored folder in the project)`);
      continue;
    }
    try {
      symlinkSync(path.join(root, name), path.join(dest, name), 'dir');
      links.push(name);
    } catch {
      notBrought.push(name);
    }
  }
  for (const name of copy) {
    if (existsSync(path.join(dest, name))) continue;
    if (!isFile(path.join(root, name))) {
      notBrought.push(`${name} (not a file in the project)`);
      continue;
    }
    try {
      mkdirSync(path.dirname(path.join(dest, name)), { recursive: true });
      copyFileSync(path.join(root, name), path.join(dest, name));
      copied.push(name);
    } catch {
      notBrought.push(name);
    }
  }
  // A submodule is an empty folder in a new copy: a run is told, rather than finding its tests fail for no visible reason.
  for (const name of submodulePaths(root)) {
    if (isDirectory(path.join(dest, name)) && readdirSync(path.join(dest, name)).length === 0) notBrought.push(`${name} (a git submodule, empty in a copy)`);
  }
  // Environment files are often secrets: they come only when listed, and a run is told when one is left behind.
  for (const name of readdirSync(root).filter((file) => /^\.env(\.|$)/.test(file))) {
    if (!copied.includes(name) && !existsSync(path.join(dest, name))) notBrought.push(`${name} (not listed in .worktreeinclude or .codoptic/worktree.json)`);
  }
  return { links, copied, notBrought };
}

/** Codoptic's own files in a copy: carried to the project or made again, so never a reason to keep the folder. */
const isAgentState = (name: string): boolean => AGENT_STATE_DIRS.some((own) => `${name}/`.startsWith(own));

/** Copies plan threads (one session's, or all of a copy's) to the same place in another folder. A failure loses only the history. */
function carryPlanThreads(from: string, to: string, sessionId?: string): void {
  const folder = (root: string) => path.join(root, '.agent', 'plan-threads');
  const prefix = sessionId === undefined ? '' : `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.`;
  try {
    const names = readdirSync(folder(from)).filter((name) => name.startsWith(prefix) && name.endsWith('.json') && lstatSync(path.join(folder(from), name)).isFile());
    if (!names.length) return;
    mkdirSync(path.join(to, '.agent'), { recursive: true });
    mkdirSync(folder(to), { recursive: true, mode: 0o700 });
    for (const name of names) {
      copyFileSync(path.join(folder(from), name), path.join(folder(to), name));
      chmodSync(path.join(folder(to), name), 0o600);
    }
  } catch {
    // There were none.
  }
}

function gitIn(dir: string, args: string[]) {
  return spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
}

/** The branch the folder is on, or undefined when its HEAD is detached. */
export function currentBranch(root: string): string | undefined {
  const name = gitIn(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return name && name !== 'HEAD' ? name : undefined;
}

/**
 * Starts a run in its conversation's copy. The copy is made the first time, on a new branch from the project's last commit (or
 * from `onto`, another branch, so this copy is stacked on it), and put back on the same branch afterwards. Refused, with the reason,
 * for a folder that is not a git repository, has no commit yet, or names a branch that is not there.
 */
export function startSessionCopy(root: string, sessionId: string, title = '', options: { onto?: string } = {}): SessionCopyStart {
  if (!isRepositoryTop(root)) return { ok: false, reason: 'This project is not a git repository, so this run cannot have its own copy. Run it in the project folder instead.' };
  if (gitIn(root, ['rev-parse', '--verify', '-q', 'HEAD']).status !== 0) return { ok: false, reason: 'This repository has no commit yet, so there is nothing to copy. Make a first commit, then start the run again.' };
  // A copy removed by hand leaves git a stale entry that would block a new one on the same branch.
  gitIn(root, ['worktree', 'prune']);
  const id = copyIdFor(sessionId);
  // A conversation keeps the branch it was given, whatever it is called later.
  const known = readRecord(root, sessionId);
  // A copy keeps the base it was made on, so a later run cannot quietly stack it on something else.
  if (options.onto !== undefined && known && known.onto !== options.onto) {
    return { ok: false, reason: `This conversation's copy already started from ${known.onto ?? 'the project\'s last commit'}, so it cannot start from ${options.onto} now.` };
  }
  const onto = known ? known.onto : options.onto;
  if (onto !== undefined && (onto.startsWith('-') || gitIn(root, ['check-ref-format', '--branch', onto]).status !== 0)) {
    return { ok: false, reason: `${onto} is not a valid branch name.` };
  }
  if (onto !== undefined && gitIn(root, ['rev-parse', '--verify', '-q', `refs/heads/${onto}`]).status !== 0) {
    return { ok: false, reason: `There is no branch called ${onto} to start the copy from.` };
  }
  const branch = known?.branch ?? copyBranchFor(sessionId, title);
  const dest = worktreePath(root, id);
  if (existsSync(dest)) {
    if (gitIn(dest, ['rev-parse', '--show-toplevel']).status !== 0) return { ok: false, reason: 'The copy for this conversation is damaged. Its folder is kept, so nothing is lost; ask for it to be cleaned up.' };
  } else {
    const onBranch = gitIn(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).status === 0;
    const made = onBranch
      ? gitIn(root, ['worktree', 'add', dest, branch])
      : gitIn(root, ['worktree', 'add', '-b', branch, dest, onto ?? 'HEAD']);
    if (made.status !== 0) {
      const lines = `${made.stderr || ''}\n${made.stdout || ''}`.split('\n').map((line) => line.trim()).filter(Boolean);
      return { ok: false, reason: `Could not make the copy: ${lines.find((line) => /fatal|error/i.test(line)) ?? lines[0] ?? 'git refused it'}` };
    }
  }
  const base = gitIn(dest, ['rev-parse', 'HEAD']).stdout.trim();
  const record = known ?? { sessionId, branch, from: currentBranch(root), base, ...(onto !== undefined ? { onto } : {}) };
  writeRecord(root, record);
  const brought = bringEssentials(root, dest);
  carryPlanThreads(root, dest, sessionId);
  // The copy starts from the last commit: changes saved only in the project folder are not in it, and the run is told so.
  const unsaved = gitIn(root, ['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean).map((line) => line.slice(3));
  const notBrought = unsaved.length
    ? [`${unsaved.length} changed file${unsaved.length === 1 ? '' : 's'} in the project folder ${unsaved.length === 1 ? 'is' : 'are'} not in this copy: ${unsaved.slice(0, 8).join(', ')}. The copy starts from the last commit.`, ...brought.notBrought]
    : brought.notBrought;
  return {
    ok: true,
    mainRoot: root,
    from: record.from,
    ...(record.onto !== undefined ? { onto: record.onto } : {}),
    notBrought,
    copy: { path: dest, branch, base, links: brought.links, copied: brought.copied },
  };
}

/**
 * Saves the run's changes on the conversation's branch, then removes the copy folder. Files that look like secrets are left out
 * and named back. The folder goes only when nothing in it is left that git does not keep: an unsaved file, a file left out, or an
 * ignored file the run made keeps it, and says which.
 */
export function finishSessionCopy(mainRoot: string, copy: SessionCopy, title = ''): SessionCopyEnd {
  const dest = copy.path;
  const run = (args: string[]) => gitIn(dest, args);
  const links = copy.links.map((name) => `:(exclude,top)${name}`);
  if (!isDirectory(dest)) return { branch: copy.branch, files: [], removed: false, problem: `The copy folder ${dest} is gone, so its changes could not be saved. Its branch ${copy.branch} keeps what was saved before.` };
  const status = run(['status', '--porcelain', '--', '.', ...links]);
  if (status.status !== 0) return { branch: copy.branch, files: [], removed: false, problem: `git status failed: ${(status.stderr || '').split('\n')[0]}. The copy is kept at ${dest}.` };
  const plan = planCommit(dest, { leaveOut: links });
  if (plan.error) return { branch: copy.branch, files: [], removed: false, problem: `git status failed: ${plan.error}. The copy is kept at ${dest}.` };
  if (plan.files.length) {
    const saved = run(['add', '-A', '--', ...plan.files]);
    const made = saved.status === 0 ? run([...identityFor(dest), 'commit', '-q', '--no-verify', '-m', title.replace(/\s+/g, ' ').trim().slice(0, 100) || `Changes from ${copy.branch}`, '--only', '--', ...plan.files]) : saved;
    if (made.status !== 0) return { branch: copy.branch, files: [], removed: false, excluded: plan.excluded, problem: `Git refused to save the changes on ${copy.branch}: ${refusalLine(made)}. The copy is kept at ${dest}.` };
  }
  // The plan's versions and its saved work are private to this Mac and not on the branch, so they move to the project.
  carryPlanThreads(dest, mainRoot);
  const files = run(['diff', '--name-only', copy.base, 'HEAD']).stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  const ignored = unsavedIgnored(mainRoot, copy);
  unlinkLinks(copy);
  const keptBack = plan.excluded.length ? ` ${describeExcluded(plan.excluded)}` : '';
  if (ignored.length) return { branch: copy.branch, files, excluded: plan.excluded, removed: false, problem: `The copy holds files git does not keep (${ignored.slice(0, 6).join(', ')}), so it is kept at ${dest}.${keptBack}` };
  if (run(['status', '--porcelain', '--', '.', ...AGENT_STATE_DIRS.map((own) => `:(exclude,top)${own.replace(/\/$/, '')}`)]).stdout.trim()) return { branch: copy.branch, files, excluded: plan.excluded, removed: false, problem: `The copy has changes that are not saved, so it is kept at ${dest}.${keptBack}` };
  const removed = removeWorktree(mainRoot, path.basename(dest));
  return { branch: copy.branch, files, excluded: plan.excluded, removed, ...(removed ? {} : { problem: `Could not remove the copy; it is still at ${dest}.` }) };
}

/** Ignored files in the copy that the run made or changed: nothing keeps them, so they are what a removal would lose. */
function unsavedIgnored(mainRoot: string, copy: SessionCopy): string[] {
  return ignoredLeftBehind(mainRoot, copy.path, copy.links.map((name) => `:(exclude,top)${name}`)).filter((name) => !isAgentState(name));
}

/** The copy's links are the project's own folders: unlink them, never remove what they point at. */
function unlinkLinks(copy: SessionCopy): void {
  for (const name of copy.links) {
    try {
      if (lstatSync(path.join(copy.path, name)).isSymbolicLink()) unlinkSync(path.join(copy.path, name));
    } catch {
      // Already gone.
    }
  }
}

/** Where a conversation's copy stands: its branch, the branch it started from, and whether its folder is still there. */
export interface SessionCopyStatus {
  branch: string;
  from?: string;
  /** The short commit the copy was first made from. */
  startedFrom?: string;
  /** The branch the copy is stacked on, when it is not the project's own last commit. */
  stackedOn?: string;
  folderKept: boolean;
  /** Files the copy's branch changes compared with the branch it started from. */
  changes: Array<{ file: string; added: number; deleted: number }>;
  /** Unsaved changes in the project folder: no commit holds them, so the copy does not have them. */
  notInCopy: string[];
}

/** True while a run is working in the conversation's copy. Such a copy is neither merged nor deleted under that run. */
export async function copyInUse(root: string, sessionId: string): Promise<boolean> {
  const dest = worktreePath(root, copyIdFor(sessionId));
  let real = dest;
  try {
    real = realpathSync(dest);
  } catch {
    // Not there: nothing can be running in it.
  }
  return (await activeProjectRoots()).has(real);
}

export function sessionCopyStatus(root: string, sessionId: string): SessionCopyStatus | null {
  const record = readRecord(root, sessionId);
  if (!record) return null;
  // A stacked copy's changes are those made since the branch it stacks on, not since the project's branch.
  const changes = changesBetween(root, record.onto ?? record.from, record.branch);
  return { branch: record.branch, from: record.from, ...(record.base ? { startedFrom: record.base.slice(0, 7) } : {}), ...(record.onto ? { stackedOn: record.onto } : {}), folderKept: existsSync(worktreePath(root, copyIdFor(sessionId))), changes, notInCopy: unsavedInProject(root) };
}

/** Changed or new files in the project folder that are not Codoptic's own state. */
function unsavedInProject(root: string): string[] {
  return gitIn(root, ['status', '--porcelain'])
    .stdout.split('\n')
    .filter(Boolean)
    .map((line) => line.slice(3).replace(/^.* -> /, ''))
    .filter((file) => !isAgentState(file));
}

function changesBetween(root: string, from: string | undefined, branch: string): SessionCopyStatus['changes'] {
  if (!from || gitIn(root, ['rev-parse', '--verify', '-q', `refs/heads/${from}`]).status !== 0) return [];
  const stats = gitIn(root, ['diff', '--numstat', `${from}...${branch}`]).stdout.split('\n').filter(Boolean);
  return stats.map((line) => {
    const [added, deleted, ...file] = line.split('\t');
    return { file: file.join('\t'), added: Number(added) || 0, deleted: Number(deleted) || 0 };
  });
}

/** True once everything the conversation did up to `at` is merged. */
export const mergedSince = (root: string, sessionId: string, at: number): boolean => (readRecord(root, sessionId)?.mergedAt ?? 0) >= at;

export type MergeOutcome =
  | { ok: true; merged: string; into: string }
  | { ok: false; reason: string; conflicts?: string[]; dirty?: string[]; /** A merge is held open in the scratch folder for the conflict screen. */ open?: boolean };

/** The scratch folder a copy's merge is made in. Its id is fixed, so the conflict screen and the queue find the same merge. */
export const copyMergeId = (sessionId: string): string => `merge-${copyIdFor(sessionId)}`;

/** The scratch folder of a copy's merge, when one is open there (a merge that conflicted and was kept). */
export function openCopyMergeRoot(root: string, sessionId: string): string | undefined {
  const folder = worktreePath(root, copyMergeId(sessionId));
  return existsSync(folder) && gitIn(folder, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0 ? folder : undefined;
}

/** Records that the copy's work was merged at this time (what the card and the queue read). */
export function markCopyMerged(root: string, sessionId: string): void {
  const record = readRecord(root, sessionId);
  if (record) writeRecord(root, { ...record, mergedAt: Date.now() });
}

/** The copy's record, or undefined when it has none. */
export const copyRecordFor = (root: string, sessionId: string): CopyRecord | undefined => readRecord(root, sessionId);

/**
 * Records a branch that a helper finished in its own folder as a copy of the project, so the merge queue can check and merge it
 * the same way as a conversation's copy. An existing record is kept as it is (a branch is recorded once).
 */
export function recordBranchCopy(root: string, sessionId: string, branch: string, from: string, base: string): void {
  if (readRecord(root, sessionId)) return;
  writeRecord(root, { sessionId, branch, from, base });
}

/**
 * Merges the conversation's branch into the branch it started from. The merge is made in a throwaway folder first, so a
 * conflict leaves the person's folder exactly as it was and names the files. Only when it is clean is the branch moved, and
 * the folder brought up to it, which refuses (and changes nothing) if a local change would be overwritten.
 */
export function mergeSessionCopy(root: string, sessionId: string, options: { keepOnConflict?: boolean } = {}): MergeOutcome {
  const record = readRecord(root, sessionId);
  if (!record) return { ok: false, reason: 'This conversation has no copy to merge.' };
  const { branch, from } = record;
  if (!from) return { ok: false, reason: 'The project folder was not on a branch when the copy was made, so there is no branch to merge into.' };
  if (currentBranch(root) !== from) return { ok: false, reason: `The project folder is on ${currentBranch(root) ?? 'no branch'}. Switch it to ${from} first, then merge.` };
  // A stacked copy carries the branch under it: that must be in the project first, or the merge would bring its work in too.
  if (record.onto && record.onto !== from && gitIn(root, ['merge-base', '--is-ancestor', record.onto, from]).status !== 0) {
    return { ok: false, reason: `This copy is stacked on ${record.onto}, which is not in ${from} yet. Merge ${record.onto} first, then this copy.` };
  }
  const touched = gitIn(root, ['diff', '--name-only', `${from}...${branch}`]).stdout.split('\n').filter(Boolean);
  const dirty = gitIn(root, ['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean).map((line) => line.slice(3));
  const overlap = dirty.filter((file) => touched.includes(file));
  if (overlap.length) return { ok: false, reason: `Your uncommitted changes in ${overlap.join(', ')} would be changed by this merge. Commit or put them aside first, then merge.`, dirty: overlap };

  const scratchId = copyMergeId(sessionId);
  const scratch = worktreePath(root, scratchId);
  // A merge held open from an earlier conflict is not thrown away: its conflicts are settled on the conflict screen first.
  if (openCopyMergeRoot(root, sessionId)) {
    const open = gitIn(scratch, ['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(Boolean);
    return { ok: false, open: true, conflicts: open, reason: 'A merge of this copy is already open. Settle its conflicts on the conflict screen first.' };
  }
  if (existsSync(scratch)) removeWorktree(root, scratchId);
  if (gitIn(root, ['worktree', 'add', '--detach', scratch, from]).status !== 0) return { ok: false, reason: 'Could not make a scratch folder for the merge. Nothing was changed.' };
  const merged = gitIn(scratch, [...identityFor(scratch), 'merge', '--no-edit', '--no-ff', '-m', `Merge ${branch} into ${from}`, branch]);
  if (merged.status !== 0) {
    const conflicts = gitIn(scratch, ['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(Boolean);
    // Kept for the conflict screen: the person's folder is still unchanged until the merge is finished there.
    if (options.keepOnConflict && conflicts.length) return { ok: false, open: true, conflicts, reason: `These files conflict: ${conflicts.join(', ')}. Settle them on the conflict screen. Your folder is not changed until then.` };
    gitIn(scratch, ['merge', '--abort']);
    removeWorktree(root, scratchId);
    return { ok: false, reason: conflicts.length ? `These files conflict: ${conflicts.join(', ')}. Nothing was changed; resolve them on the branch and merge again.` : 'The merge could not be made. Nothing was changed.', conflicts };
  }
  const newTip = gitIn(scratch, ['rev-parse', 'HEAD']).stdout.trim();
  removeWorktree(root, scratchId);
  // Moves the branch and the folder together. A fast-forward keeps what is staged and what is not, and refuses, changing nothing,
  // when a local change or an untracked file would be overwritten.
  const brought = gitIn(root, ['-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', '-q', newTip]);
  if (brought.status !== 0) return { ok: false, reason: `A local change would be overwritten by this merge, so nothing was changed. ${(brought.stderr || '').split('\n')[0]}` };
  writeRecord(root, { ...record, mergedAt: Date.now() });
  return { ok: true, merged: newTip, into: from };
}

export type DeleteOutcome = { ok: true; removed: boolean; branchKept: string } | { ok: false; needsConfirm: true; unsaved: string[] } | { ok: false; reason: string };

/**
 * Deletes the conversation's copy folder. Its branch stays, so the work on it is kept. Asks first (needsConfirm) when the folder
 * holds anything git does not keep, and goes ahead only when `force` is set.
 */
export function deleteSessionCopy(root: string, sessionId: string, options: { force?: boolean } = {}): DeleteOutcome {
  const record = readRecord(root, sessionId);
  if (!record) return { ok: false, reason: 'This conversation has no copy.' };
  const dest = worktreePath(root, copyIdFor(sessionId));
  if (!existsSync(dest)) return { ok: true, removed: false, branchKept: record.branch };
  const copy: SessionCopy = { path: dest, branch: record.branch, base: '', links: listedLinks(dest), copied: [] };
  const uncommitted = gitIn(dest, ['status', '--porcelain', '--', '.', ...copy.links.map((name) => `:(exclude,top)${name}`)]).stdout.split('\n').filter(Boolean).map((line) => line.slice(3));
  const unsaved = [...uncommitted, ...unsavedIgnored(root, copy)];
  if (unsaved.length && !options.force) return { ok: false, needsConfirm: true, unsaved: unsaved.slice(0, 12) };
  unlinkLinks(copy);
  const removed = removeWorktree(root, copyIdFor(sessionId));
  return removed ? { ok: true, removed: true, branchKept: record.branch } : { ok: false, reason: `Could not remove the copy at ${dest}. Its branch ${record.branch} is kept.` };
}

/** The links a copy has, read from the copy's own folder: a symbolic link there is one the copy made. */
function listedLinks(dest: string): string[] {
  try {
    return readdirSync(dest).filter((name) => {
      try {
        return lstatSync(path.join(dest, name)).isSymbolicLink();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}
