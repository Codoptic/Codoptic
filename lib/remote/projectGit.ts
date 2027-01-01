import { unnamedProvider } from '@/lib/health/unnamedProvider';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { makeProvider } from '@/lib/agent/providers';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { getProviderDefaultModel, getProviderFastModel } from '@/lib/agent/utils/provider-models';
import { holdsCredential } from '@/lib/code-space/runtime/commitSafety';
import { listBranches, switchBranch, type BranchChoice } from '@/lib/code-space/runtime/gitBranches';
import { readGitChanges, runGit, type ChangedPath } from '@/lib/code-space/runtime/gitManager';
import { gh, type GhResult } from '@/lib/code-space/runtime/pullRequests/gh';
import { FAILING_CONCLUSIONS, pullRequestUrlFrom, readSnapshot } from '@/lib/code-space/runtime/pullRequests/github';
import { isSecretFilePath, resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';
import { PublicError } from '@/lib/code-space/runtime/publicErrors';
import { WORKSPACE_BUSY_MESSAGE, whileHoldingWorkspace } from '@/lib/code-space/runtime/workspaceLock';
import { redactSecretText } from '@/lib/security/secrets';

/** What the phone's Git page does, through the same git and gh calls the Mac uses. Every path is relative to the project. */

/** Longer than this is cut, and the page says so. */
export const DIFF_LIMIT = 200 * 1024;
const RECENT = 15;
const PUSH_TIMEOUT = 120_000;
const SAFE_HASH = /^[0-9a-f]{4,40}$/;
const SHOWN_LINES = 6;

/** A refusal the page can say in plain words. */
export class GitRefusal extends Error {
  constructor(readonly code: string, message: string, readonly status = 409, readonly detail?: string[]) {
    super(message);
  }
}

export type GitRepo = 'none' | 'nested' | 'top';

export interface GitCommit { hash: string; subject: string; author: string; at: number }

export interface GitView {
  repo: GitRepo;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  defaultBranch: string | null;
  hasRemote: boolean;
  /** A merge or a rebase is unfinished in this project. */
  operation: 'merge' | 'rebase' | null;
  files: ChangedPath[];
  commits: GitCommit[];
  /** Subjects of the commits this branch adds to the default branch, newest first: what a pull request would hold. */
  adds: string[];
  branches: BranchChoice[];
}

/** A path inside the project, written the way git writes it. Option-looking names, absolute paths and `..` are refused. */
export function safeRelative(file: string): boolean {
  if (!file || file.length > 1_000 || file.startsWith('-') || file.startsWith('/') || file.includes('\0') || file.includes('\\')) return false;
  return !file.split('/').some((part) => part === '' || part === '.' || part === '..');
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function lastLines(text: string, count = SHOWN_LINES): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).slice(-count);
}

async function repoStateOf(root: string): Promise<GitRepo> {
  if ((await runGit(root, ['rev-parse', '--is-inside-work-tree']).catch(() => '')) !== 'true') return 'none';
  // Git reports paths from the top of its repository; a folder inside one would name them differently.
  const prefix = await runGit(root, ['rev-parse', '--show-prefix']).catch(() => '');
  return prefix ? 'nested' : 'top';
}

async function requireTop(root: string): Promise<void> {
  const state = await repoStateOf(root);
  if (state === 'none') throw new GitRefusal('not_repo', 'This folder is not a git repository. Start git here first.');
  if (state === 'nested') throw new GitRefusal('nested', 'This folder is inside another git repository. Use that repository on your Mac.');
}

const configOf = (root: string, key: string) => runGit(root, ['config', '--get', key]).then((value) => value || null, () => null);
const currentBranch = (root: string) => runGit(root, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '');

async function defaultBranchOf(root: string, branches: BranchChoice[]): Promise<string | null> {
  const remote = await runGit(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']).catch(() => '');
  if (remote) return remote.replace(/^origin\//, '');
  return ['main', 'master'].find((name) => branches.some((branch) => branch.name === name)) ?? null;
}

/** The branch the remote itself calls its default. Asked for before a push, because a project made here may never have been told. */
async function defaultOnRemote(root: string, remote: string, known: string | null): Promise<string | null> {
  const answer = await runGit(root, ['ls-remote', '--symref', remote, 'HEAD'], { timeout: 20_000 }).catch(() => '');
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(answer)?.[1] ?? known;
}

async function remoteFor(root: string, branch: string): Promise<string | null> {
  const linked = await configOf(root, `branch.${branch}.remote`);
  if (linked) return linked;
  const names = (await runGit(root, ['remote']).catch(() => '')).split('\n').filter(Boolean);
  return names.includes('origin') ? 'origin' : (names[0] ?? null);
}

async function operationOf(root: string): Promise<'merge' | 'rebase' | null> {
  if (await runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(() => true, () => false)) return 'merge';
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const at = await runGit(root, ['rev-parse', '--git-path', name]).catch(() => '');
    if (at && (await fs.stat(path.resolve(root, at)).then(() => true, () => false))) return 'rebase';
  }
  return null;
}

async function recentCommits(root: string): Promise<GitCommit[]> {
  const text = await runGit(root, ['log', `-n${RECENT}`, '--format=%h%x1f%s%x1f%an%x1f%at']).catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => {
    const [hash = '', subject = '', author = '', at = ''] = line.split('\x1f');
    return { hash, subject, author, at: Number(at) || 0 };
  });
}

/** What the current branch adds to the default branch, read against the remote's copy when there is one. */
async function addedSubjects(root: string, defaultBranch: string | null): Promise<string[]> {
  if (!defaultBranch) return [];
  for (const base of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
    const text = await runGit(root, ['log', `-n${RECENT}`, '--no-merges', '--format=%s', `${base}..HEAD`, '--']).catch(() => null);
    if (text !== null) return text.split('\n').filter(Boolean);
  }
  return [];
}

/** The page's view of a project's git: branch, changes, recent commits and branches. Read only. */
export async function readProjectGit(root: string): Promise<GitView> {
  const repo = await repoStateOf(root);
  if (repo !== 'top') return { repo, branch: null, upstream: null, ahead: 0, behind: 0, defaultBranch: null, hasRemote: false, operation: null, files: [], commits: [], adds: [], branches: [] };
  const [changes, commits, branches, operation, remotes] = await Promise.all([
    readGitChanges(root),
    recentCommits(root),
    listBranches(root).then((list) => list ?? []),
    operationOf(root),
    runGit(root, ['remote']).catch(() => ''),
  ]);
  const defaultBranch = await defaultBranchOf(root, branches);
  return {
    repo,
    branch: changes.branch,
    upstream: changes.upstream,
    ahead: changes.ahead,
    behind: changes.behind,
    defaultBranch,
    hasRemote: remotes.trim() !== '',
    operation,
    files: changes.files,
    commits,
    adds: changes.branch === defaultBranch ? [] : await addedSubjects(root, defaultBranch),
    branches,
  };
}

export interface DiffView { path: string; diff: string; cut: boolean }

/** A file that is not tracked yet, shown as all added. Large or binary files are said so, not shown. */
async function addedText(root: string, file: string): Promise<string> {
  const full = await resolveWorkspacePath(root, file, { allowMissing: true });
  if (!full) throw new GitRefusal('outside', 'That file is outside the project.', 400);
  // What git would keep for a link is where it points, never what is there.
  const lexical = path.join(root, file);
  if ((await fs.lstat(lexical).catch(() => null))?.isSymbolicLink()) return `diff --git a/${file} b/${file}\nnew file mode 120000\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${await fs.readlink(lexical)}\n`;
  if (isSecretFilePath(path.relative(await fs.realpath(root), full))) throw new GitRefusal('secret', 'That leads to a secret file, so it is not shown.', 403);
  const stat = await fs.stat(full).catch(() => null);
  if (!stat?.isFile()) return '';
  if (stat.size > 5 * 1024 * 1024) return `Not shown: ${file} is too large for a phone.`;
  const bytes = await fs.readFile(full);
  if (bytes.subarray(0, 8000).includes(0)) return `Not shown: ${file} is a binary file.`;
  const lines = bytes.toString('utf8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return `diff --git a/${file} b/${file}\nnew file mode 100644\n`;
  return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`;
}

/** The diff of one file: unstaged or staged, or what one commit did to it. Secret files are refused; secrets in the text are redacted. */
export async function diffOf(root: string, input: { path: string; staged: boolean; commit?: string }): Promise<DiffView> {
  if (!safeRelative(input.path)) throw new GitRefusal('bad_path', 'That is not a file in this project.', 400);
  if (isSecretFilePath(input.path)) throw new GitRefusal('secret', 'That is a secret file, so it is not shown.', 403);
  await requireTop(root);
  let text: string;
  if (input.commit) {
    if (!SAFE_HASH.test(input.commit)) throw new GitRefusal('bad_commit', 'That is not a commit in this project.', 400);
    text = await runGit(root, ['show', '--format=', '--no-color', '-p', '-M', input.commit, '--', input.path], { raw: true });
  } else {
    if (!(await resolveWorkspacePath(root, input.path, { allowMissing: true }))) throw new GitRefusal('outside', 'That file is outside the project.', 400);
    const tracked = (await runGit(root, ['ls-files', '-z', '--', input.path], { raw: true }).catch(() => '')) !== '';
    text = input.staged || tracked
      ? await runGit(root, ['diff', ...(input.staged ? ['--cached'] : []), '--no-color', '-U3', '--', input.path], { raw: true })
      : await addedText(root, input.path);
  }
  text = redactSecretText(text);
  let cut = false;
  if (Buffer.byteLength(text, 'utf8') > DIFF_LIMIT) {
    text = Buffer.from(text, 'utf8').subarray(0, DIFF_LIMIT).toString('utf8');
    cut = true;
  }
  return { path: input.path, diff: text, cut };
}

export interface CommitFile { path: string; oldPath?: string; kind: string; added: number; removed: number }

const KIND_WORDS: Record<string, string> = { M: 'modified', A: 'new', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' };

/** The files one commit changed, with counts. */
export async function commitFilesOf(root: string, hash: string): Promise<{ hash: string; subject: string; files: CommitFile[] }> {
  if (!SAFE_HASH.test(hash)) throw new GitRefusal('bad_commit', 'That is not a commit in this project.', 400);
  await requireTop(root);
  const [names, numbers, subject] = await Promise.all([
    runGit(root, ['diff-tree', '-r', '--root', '--no-commit-id', '--name-status', '-z', '-M', hash], { raw: true }),
    runGit(root, ['diff-tree', '-r', '--root', '--no-commit-id', '--numstat', '-z', '-M', hash], { raw: true }),
    runGit(root, ['log', '-1', '--format=%s', hash]).catch(() => ''),
  ]);
  const counts = new Map<string, { added: number; removed: number }>();
  const numberFields = numbers.split('\0');
  for (let index = 0; index < numberFields.length; index += 1) {
    const field = numberFields[index];
    if (!field) continue;
    const [added = '0', removed = '0', ...rest] = field.split('\t');
    let file = rest.join('\t');
    if (file === '') {
      file = numberFields[index + 2] ?? '';
      index += 2;
    }
    counts.set(file, { added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  const fields = names.split('\0').filter((field, index, all) => field !== '' || index < all.length - 1);
  const files: CommitFile[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const code = fields[index]!;
    const letter = code[0] ?? 'M';
    if (letter === 'R' || letter === 'C') {
      const oldPath = fields[index + 1] ?? '';
      const file = fields[index + 2] ?? '';
      index += 2;
      files.push({ path: file, oldPath, kind: KIND_WORDS[letter] ?? 'modified', ...(counts.get(file) ?? { added: 0, removed: 0 }) });
    } else {
      const file = fields[index + 1] ?? '';
      index += 1;
      files.push({ path: file, kind: KIND_WORDS[letter] ?? 'modified', ...(counts.get(file) ?? { added: 0, removed: 0 }) });
    }
  }
  return { hash, subject, files };
}

export interface PullView {
  number: number;
  title: string;
  state: string;
  url: string;
  review: string;
  checks: Array<{ name: string; state: string; url: string }>;
}

const REVIEW_WORDS: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' };

function checkWord(conclusion: string): string {
  if (conclusion === '') return 'running';
  if (FAILING_CONCLUSIONS.has(conclusion)) return 'failed';
  if (conclusion === 'SUCCESS') return 'passed';
  if (conclusion === 'NEUTRAL' || conclusion === 'SKIPPED') return 'skipped';
  return 'other';
}

/** The pull request of the current branch, or null when there is none. A plain sentence when gh is missing or signed out. */
export async function pullRequestOf(root: string): Promise<{ pull: PullView | null; unavailable?: string }> {
  const read = await readSnapshot(root);
  if (read.ok) {
    const snapshot = read.snapshot;
    return {
      pull: {
        number: snapshot.number,
        title: snapshot.title,
        state: snapshot.state.toLowerCase(),
        url: snapshot.url,
        review: REVIEW_WORDS[snapshot.reviewDecision] ?? 'no review yet',
        checks: snapshot.checks.map((check) => ({ name: check.name, state: checkWord(check.conclusion), url: check.url })),
      },
    };
  }
  if (read.kind === 'failed' && /no pull requests? found/i.test(read.message)) return { pull: null };
  if (read.kind === 'missing' || read.kind === 'signed_out') return { pull: null, unavailable: read.message };
  return { pull: null, unavailable: `The pull request could not be read. ${read.message}` };
}

// ---- Changing actions -------------------------------------------------------------------------

const requestId = z.string().min(8).max(64);
const files = z.array(z.string().min(1).max(1_000)).min(1).max(500);
const name = z.string().trim().min(1).max(200).refine((value) => !value.startsWith('-'), 'A name cannot start with -');

export const GitActionSchema = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('commit'), requestId, files, message: z.string().trim().min(1).max(2_000), amend: z.literal(false).optional() }),
  z.strictObject({ do: z.literal('push'), requestId, confirmDefault: z.boolean().optional() }),
  z.strictObject({ do: z.literal('pull'), requestId }),
  z.strictObject({ do: z.literal('switch'), requestId, name, create: z.boolean() }),
  z.strictObject({ do: z.literal('discard'), requestId, files }),
  z.strictObject({ do: z.literal('undo_discard'), requestId, undoId: z.string().regex(/^[a-z0-9-]{6,40}$/) }),
  z.strictObject({ do: z.literal('open_pull'), requestId, title: z.string().trim().min(1).max(200).refine((value) => !value.startsWith('-'), 'A title cannot start with -'), body: z.string().max(8_000), base: name.optional(), draft: z.boolean().optional() }),
  z.strictObject({ do: z.literal('init'), requestId }),
  z.strictObject({ do: z.literal('suggest_message'), files }),
]);
export type GitAction = z.infer<typeof GitActionSchema>;

export type GitResult =
  | { ok: true; said: string; hash?: string; undoId?: string; url?: string; number?: number; message?: string }
  | { ok: false; code: string; said: string; detail?: string[] };

export interface GitDeps {
  /** A short model answer for a commit message, or null. Tests replace it. */
  draft?: (prompt: string) => Promise<string | null>;
}

/** Runs `work` while this project is held alone. One changing action at a time: a second one is told to wait. */
async function changing<T>(root: string, label: string, work: () => Promise<T>): Promise<T> {
  const held = await whileHoldingWorkspace(root, `git-${label}-${Date.now()}-${randomBytes(4).toString('hex')}`, work);
  if (!held) throw new GitRefusal('busy', WORKSPACE_BUSY_MESSAGE.replace('then restore', 'then try again'), 409);
  return held.result;
}

/**
 * The files a change applies to: the ones the person chose, plus the other side of a rename, so a rename moves whole.
 * A file that has not changed is refused rather than added.
 */
export function chooseFiles(changed: ChangedPath[], wanted: string[]): string[] {
  const known = new Set(changed.map((file) => file.path));
  const partner = new Map<string, string>();
  for (const file of changed) {
    if (!file.oldPath) continue;
    partner.set(file.path, file.oldPath);
    partner.set(file.oldPath, file.path);
  }
  const out = new Set<string>();
  for (const file of wanted) {
    if (!safeRelative(file)) throw new GitRefusal('bad_path', `That file name is not allowed: ${file}`, 400);
    if (!known.has(file) && !partner.has(file)) throw new GitRefusal('not_changed', `${file} has not changed, so there is nothing to change for it.`, 409);
    out.add(file);
    const other = partner.get(file);
    if (other) out.add(other);
  }
  return [...out];
}

function assertNotSecret(file: string, verb: string): void {
  if (isSecretFilePath(file)) throw new GitRefusal('secret', `${verb} ${file}: it looks like a secret file. Leave it out.`, 409);
}

/** The git error as text, with secrets taken out, and the hook's last lines when a hook is what stopped it. */
function gitFailure(error: unknown): { text: string; lines: string[] } {
  const stderr = String((error as { stderr?: unknown })?.stderr ?? '');
  const text = redactSecretText(stderr || String((error as Error)?.message ?? 'git failed'));
  return { text, lines: lastLines(text) };
}

/** Whether the project has one of these hooks. Git's own message does not always name the hook that stopped it. */
async function hasHook(root: string, names: string[]): Promise<boolean> {
  for (const name of names) {
    const at = await runGit(root, ['rev-parse', '--git-path', `hooks/${name}`]).catch(() => '');
    if (at && (await fs.stat(path.resolve(root, at)).then((info) => info.isFile(), () => false))) return true;
  }
  return false;
}

async function commit(root: string, action: Extract<GitAction, { do: 'commit' }>): Promise<GitResult> {
  await requireTop(root);
  const changes = await readGitChanges(root);
  const chosen = chooseFiles(changes.files, action.files);
  for (const file of chosen) {
    assertNotSecret(file, 'Not committed.');
    const full = await resolveWorkspacePath(root, file, { allowMissing: true });
    if (!full) throw new GitRefusal('outside', `Not committed. ${file} is outside the project.`, 400);
    if (holdsCredential(full)) throw new GitRefusal('credential', `Not committed. ${file} holds what looks like a credential. Leave it out.`, 409);
  }
  const operation = await operationOf(root);
  if (operation === 'rebase') throw new GitRefusal('rebase', 'A rebase is unfinished in this project. Finish it on your Mac first.', 409);
  const everything = changes.files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])]);
  // A merge is finished by committing all of it together; a part would leave the merge unfinished.
  if (operation === 'merge' && !everything.every((file) => chosen.includes(file))) {
    throw new GitRefusal('merging', 'A merge is unfinished. Choose every changed file, or finish the merge on your Mac.', 409);
  }
  // A path that is gone from the folder (a deleted file, or the old name of a rename) is staged as a removal.
  const present: string[] = [];
  const gone: string[] = [];
  for (const file of chosen) (await fs.lstat(path.join(root, file)).then(() => true, () => false) ? present : gone).push(file);
  if (present.length) await runGit(root, ['add', '-A', '--', ...present]);
  if (gone.length) await runGit(root, ['rm', '-q', '--cached', '--ignore-unmatch', '--', ...gone]);
  // --only commits exactly these paths and leaves whatever else was staged as it was.
  const args = operation === 'merge' ? ['commit', '-m', action.message] : ['commit', '-m', action.message, '--only', '--', ...chosen];
  try {
    await runGit(root, args, { timeout: PUSH_TIMEOUT });
  } catch (error) {
    const { text, lines } = gitFailure(error);
    if (/Please tell me who you are|user\.email|user\.name/.test(text)) throw new GitRefusal('identity', 'Not committed. Git does not know who you are. Set your name and email on your Mac.', 409);
    if (await hasHook(root, ['pre-commit', 'prepare-commit-msg', 'commit-msg'])) throw new GitRefusal('hook', 'Not committed. A commit hook stopped it:', 409, lines);
    throw new GitRefusal('failed', `Not committed. ${lines.at(-1) ?? 'Git refused.'}`, 409, lines);
  }
  const hash = await runGit(root, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, said: `Committed ${plural(chosen.length, 'file')} as ${hash}.`, hash };
}

async function pushTo(root: string, branch: string, remote: string, defaultBranch: string | null): Promise<GitResult> {
  const merge = await configOf(root, `branch.${branch}.merge`);
  // A branch made from origin/main follows main. Pushing it means putting this branch up, never adding to main unasked.
  const target = merge?.startsWith('refs/heads/') && merge !== `refs/heads/${defaultBranch}` ? merge : `refs/heads/${branch}`;
  // One branch, by name, without force: git refuses a push that would lose commits on the remote.
  try {
    await runGit(root, ['push', '-u', remote, `refs/heads/${branch}:${target}`], { timeout: PUSH_TIMEOUT });
  } catch (error) {
    const { text, lines } = gitFailure(error);
    if (/rejected|non-fast-forward|fetch first/i.test(text)) throw new GitRefusal('rejected', 'Not pushed. The remote has commits you do not have. Pull first, then push.', 409, lines);
    if (/Authentication failed|could not read Username|Permission denied|Repository not found|could not read from remote/i.test(text)) throw new GitRefusal('auth', 'Not pushed. Git could not sign in to the remote from this Mac.', 409);
    if (await hasHook(root, ['pre-push'])) throw new GitRefusal('hook', 'Not pushed. A hook stopped it:', 409, lines);
    throw new GitRefusal('failed', `Not pushed. ${lines.at(-1) ?? 'Git refused.'}`, 409, lines);
  }
  return { ok: true, said: `Pushed ${branch} to ${remote}.` };
}

async function push(root: string, confirmDefault: boolean): Promise<GitResult> {
  await requireTop(root);
  const branch = await currentBranch(root);
  if (!branch) throw new GitRefusal('detached', 'Not on a branch. Switch to a branch first.', 409);
  const remote = await remoteFor(root, branch);
  if (!remote) throw new GitRefusal('no_remote', 'There is no remote to push to yet. Add one on your Mac.', 409);
  const defaultBranch = await defaultOnRemote(root, remote, await defaultBranchOf(root, await listBranches(root).then((list) => list ?? [])));
  // The default branch goes up only after the person confirms it in the page.
  if (branch === defaultBranch && !confirmDefault) throw new GitRefusal('confirm_default', `${branch} is the default branch. Push it?`, 409);
  return pushTo(root, branch, remote, defaultBranch);
}

async function pull(root: string): Promise<GitResult> {
  await requireTop(root);
  if (await operationOf(root)) throw new GitRefusal('operation', 'A merge or rebase is unfinished. Finish it on your Mac first.', 409);
  const upstream = await runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '');
  if (!upstream) throw new GitRefusal('no_upstream', 'This branch has nothing to pull from yet. Push it first.', 409);
  const before = await runGit(root, ['rev-parse', 'HEAD']).catch(() => '');
  try {
    // Fast-forward only: a pull never makes a merge or a rebase on its own.
    await runGit(root, ['pull', '--ff-only', '--no-rebase'], { timeout: PUSH_TIMEOUT });
  } catch (error) {
    const { text, lines } = gitFailure(error);
    if (/fast-forward|diverg/i.test(text)) throw new GitRefusal('diverged', 'Not pulled. Your branch and the remote have both changed. Pull on your Mac to merge them.', 409, lines);
    if (/would be overwritten|Your local changes/i.test(text)) throw new GitRefusal('local_changes', 'Not pulled. Commit or discard your changes first.', 409, lines);
    throw new GitRefusal('failed', `Not pulled. ${lines.at(-1) ?? 'Git refused.'}`, 409, lines);
  }
  const after = await runGit(root, ['rev-parse', 'HEAD']).catch(() => '');
  return { ok: true, said: after === before ? 'Already up to date.' : `Pulled. Now at ${after.slice(0, 7)}.` };
}

/** Makes a copy of the chosen files as they are now, in a commit kept under refs/codoptic/discarded. Nothing is lost by a discard. */
async function keepCopy(root: string, paths: string[], stamp: string): Promise<void> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-keep-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(work, 'index'), GIT_AUTHOR_NAME: 'Codoptic', GIT_AUTHOR_EMAIL: 'codoptic@localhost', GIT_COMMITTER_NAME: 'Codoptic', GIT_COMMITTER_EMAIL: 'codoptic@localhost' };
    const head = await runGit(root, ['rev-parse', '-q', '--verify', 'HEAD']).catch(() => '');
    if (head) await runGit(root, ['read-tree', head], { env });
    await runGit(root, ['add', '-A', '--', ...paths], { env });
    const tree = await runGit(root, ['write-tree'], { env });
    const commit = await runGit(root, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', JSON.stringify({ kept: 'discarded', stamp, paths })], { env });
    await runGit(root, ['update-ref', `refs/codoptic/discarded/${stamp}`, commit]);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** Removes an untracked file. The name is checked to stay inside the project, and a link is removed, never its target. */
async function removeFile(root: string, file: string): Promise<void> {
  if (!(await resolveWorkspacePath(root, file, { allowMissing: true }))) return;
  const lexical = path.join(root, file);
  const stat = await fs.lstat(lexical).catch(() => null);
  if (stat && (stat.isFile() || stat.isSymbolicLink())) await fs.unlink(lexical);
}

async function discard(root: string, wanted: string[]): Promise<GitResult> {
  await requireTop(root);
  const changes = await readGitChanges(root);
  const chosen = chooseFiles(changes.files, wanted);
  for (const file of chosen) assertNotSecret(file, 'Not discarded.');
  const stamp = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  await keepCopy(root, chosen, stamp);
  for (const file of chosen) {
    const inHead = await runGit(root, ['cat-file', '-e', `HEAD:${file}`]).then(() => true, () => false);
    if (inHead) {
      await runGit(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file]);
    } else {
      await runGit(root, ['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', file]).catch(() => undefined);
      await removeFile(root, file);
    }
  }
  return { ok: true, said: `Discarded ${plural(wanted.length, 'file')}. Undo puts ${wanted.length === 1 ? 'it' : 'them'} back.`, undoId: stamp };
}

async function undoDiscard(root: string, stamp: string): Promise<GitResult> {
  await requireTop(root);
  const ref = `refs/codoptic/discarded/${stamp}`;
  const copy = await runGit(root, ['rev-parse', '-q', '--verify', ref]).catch(() => '');
  if (!copy) throw new GitRefusal('gone', 'Nothing to put back. It was already put back, or the copy is gone.', 409);
  let paths: string[];
  try {
    paths = (JSON.parse(await runGit(root, ['log', '-1', '--format=%B', copy])) as { paths?: string[] }).paths ?? [];
  } catch {
    throw new GitRefusal('failed', 'Not put back. The copy could not be read.', 409);
  }
  // Checked before anything is touched: what was written since the discard is newer than the copy.
  const since = new Set((await readGitChanges(root)).files.flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])]));
  const newer = paths.find((file) => since.has(file));
  if (newer) throw new GitRefusal('changed', `Not put back. ${newer} has changed since, and putting the old one back would lose that.`, 409);
  for (const file of paths.filter(safeRelative)) {
    const inCopy = await runGit(root, ['cat-file', '-e', `${copy}:${file}`]).then(() => true, () => false);
    // Only the files come back. The index is left as it is, so an untracked file is untracked again.
    if (inCopy) await runGit(root, ['restore', `--source=${copy}`, '--worktree', '--', file]);
    // It was not there when it was discarded, so putting back means it is gone again.
    else await removeFile(root, file);
  }
  await runGit(root, ['update-ref', '-d', ref]);
  return { ok: true, said: `Put back ${plural(paths.length, 'file')}.` };
}

async function init(root: string): Promise<GitResult> {
  const state = await repoStateOf(root);
  if (state === 'nested') throw new GitRefusal('nested', 'This folder is inside another git repository. Use that repository on your Mac.', 409);
  if (state === 'top') throw new GitRefusal('already', 'Git is already set up here.', 409);
  await runGit(root, ['init', '-q']);
  return { ok: true, said: 'Git is started here. Nothing is committed yet.' };
}

async function openPull(root: string, action: Extract<GitAction, { do: 'open_pull' }>): Promise<GitResult> {
  await requireTop(root);
  const branch = await currentBranch(root);
  if (!branch) throw new GitRefusal('detached', 'Not on a branch. Switch to a branch first.', 409);
  const known = await defaultBranchOf(root, await listBranches(root).then((list) => list ?? []));
  const remote = await remoteFor(root, branch);
  const defaultBranch = remote ? await defaultOnRemote(root, remote, known) : known;
  if (branch === defaultBranch) throw new GitRefusal('default', 'Make a new branch first. A pull request needs its own branch.', 409);
  if (!remote) throw new GitRefusal('no_remote', 'There is no remote to push to yet. Add one on your Mac.', 409);
  // The branch goes up first, so the pull request has something to show. Pushing an up-to-date branch is a no-op.
  await pushTo(root, branch, remote, defaultBranch);
  const args = ['pr', 'create', '--title', action.title, '--body', action.body || action.title, ...(action.base ? ['--base', action.base] : []), ...(action.draft ? ['--draft'] : [])];
  const made: GhResult = await gh(args, root, 90_000);
  if (!made.ok) {
    if (/already exists/i.test(made.message)) throw new GitRefusal('exists', 'There is already a pull request for this branch.', 409);
    throw new GitRefusal(made.kind, made.message, 409);
  }
  const url = pullRequestUrlFrom(made.stdout);
  const number = url ? Number(/\/pull\/(\d+)/.exec(url)?.[1]) : undefined;
  return { ok: true, said: number ? `Opened pull request #${number}.` : 'Opened the pull request.', ...(url ? { url } : {}), ...(number ? { number } : {}) };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The model did not answer in time.')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The Mac's default provider writes a short line; no key or no answer returns null, and the caller falls back. */
async function modelDraft(prompt: string): Promise<string | null> {
  const providerId = unnamedProvider();
  const provider = makeProvider(providerId, { apiKey: resolveProviderApiKey(providerId, '') });
  const model = getProviderFastModel(providerId, getProviderDefaultModel(providerId));
  const answer = await withTimeout(provider.chat({ messages: [{ role: 'user', content: prompt }], model, maxTokens: 300 }), 25_000);
  return typeof answer === 'string' ? answer : null;
}

/** A commit message for the chosen files, from their diff. Trailers are never kept; without a model, the file names say it. */
export function cleanMessage(text: string): string {
  const body = text.replace(/^```[a-z]*\n?|\n?```$/gim, '').replace(/^["']|["']$/g, '');
  return body
    .split('\n')
    .filter((line) => !/^\s*(co-authored-by|generated with)\b/i.test(line))
    .join('\n')
    .trim()
    .slice(0, 2_000);
}

async function suggest(root: string, wanted: string[], deps: GitDeps): Promise<string> {
  await requireTop(root);
  const changes = await readGitChanges(root);
  // A secret can be ticked by mistake. It is refused at the commit, and must not reach the model before that.
  const chosen = chooseFiles(changes.files, wanted).filter((file) => !isSecretFilePath(file) && !holdsCredential(path.join(root, file)));
  if (!chosen.length) throw new GitRefusal('secret', 'Those look like secret files. Leave them out.', 409);
  const tracked = chosen.filter((file) => changes.files.some((entry) => entry.path === file && !entry.untracked));
  const untracked = chosen.filter((file) => !tracked.includes(file));
  const diff = tracked.length ? await runGit(root, ['diff', 'HEAD', '--no-color', '-U1', '--', ...tracked], { raw: true }).catch(() => '') : '';
  const notes = untracked.map((file) => `New file: ${file}`).join('\n');
  const clipped = redactSecretText(`${notes}\n${diff}`).slice(0, 12_000);
  const prompt = `Write one git commit message for these changes. First line: imperative, under 72 characters, no full stop. An optional short body after a blank line. Plain text only, no quotes, no trailers such as Co-Authored-By.\n\nFiles: ${chosen.join(', ')}\n\nChanges:\n${clipped}`;
  const drafted = await (deps.draft ?? modelDraft)(prompt).catch(() => null);
  const cleaned = drafted ? cleanMessage(drafted) : '';
  if (cleaned) return cleaned;
  const shown = chosen.slice(0, 3).join(', ');
  return `Update ${shown}${chosen.length > 3 ? ` and ${chosen.length - 3} more` : ''}`;
}

/** Runs one action. Refusals come back with their status; a failure nobody expected is said plainly and logged without detail. */
export async function runGitAction(root: string, action: GitAction, deps: GitDeps = {}): Promise<{ status: number; body: GitResult & { message?: string } }> {
  try {
    switch (action.do) {
      case 'commit': return { status: 200, body: await changing(root, 'commit', () => commit(root, action)) };
      case 'push': return { status: 200, body: await changing(root, 'push', () => push(root, action.confirmDefault === true)) };
      case 'pull': return { status: 200, body: await changing(root, 'pull', () => pull(root)) };
      case 'discard': return { status: 200, body: await changing(root, 'discard', () => discard(root, action.files)) };
      case 'undo_discard': return { status: 200, body: await changing(root, 'undo', () => undoDiscard(root, action.undoId)) };
      case 'open_pull': return { status: 200, body: await changing(root, 'pull-request', () => openPull(root, action)) };
      case 'init': return { status: 200, body: await changing(root, 'init', () => init(root)) };
      case 'switch': {
        // switchBranch holds the project itself, so it is not wrapped here.
        await requireTop(root);
        try {
          await switchBranch(root, action.name, action.create);
        } catch (error) {
          if (error instanceof PublicError) throw new GitRefusal('switch', error.message, error.status);
          throw error;
        }
        return { status: 200, body: { ok: true, said: action.create ? `Made ${action.name} and switched to it.` : `Switched to ${action.name}.` } };
      }
      case 'suggest_message': return { status: 200, body: { ok: true, said: 'Suggested a message.', message: await suggest(root, action.files, deps) } };
    }
  } catch (error) {
    if (error instanceof GitRefusal) return { status: error.status, body: { ok: false, code: error.code, said: error.message, ...(error.detail?.length ? { detail: error.detail } : {}) } };
    console.error('[phone] git action failed', error instanceof Error ? redactSecretText(error.message) : 'unknown');
    return { status: 500, body: { ok: false, code: 'failed', said: 'Git could not do that. Nothing else was changed.' } };
  }
  return { status: 500, body: { ok: false, code: 'failed', said: 'Git could not do that.' } };
}
