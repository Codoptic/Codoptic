import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { loadRun, type NodeRecord } from './workflowStore';

/**
 * Undo for a finished workflow run. It takes back exactly what the run merged: each merge commit the run made is reverted
 * (a new commit, so history is kept). Nothing is reset. A revert is refused when a later change touched the same lines, and
 * the files are named. The person's own changes, committed or not, are left as they are: the revert is made in a temporary
 * index that starts from HEAD, and only the run's lines are changed in the working tree.
 *
 * The state is read from the repository (the commit subjects `Undo workflow /name run` and `Redo workflow /name run`), so it
 * survives a restart. Undo of the undo is a revert of that undo commit.
 */

const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];
const IDENTITY = ['-c', 'user.name=Codoptic', '-c', 'user.email=run@codoptic.invalid'];

export type UndoStatus = 'undone' | 'redone' | 'refused' | 'already' | 'nothing' | 'failed';

export interface WorkflowUndoResult {
  status: UndoStatus;
  /** The commit made by this undo or redo. */
  commit?: string;
  /** Files named when refused, or changed when undone. */
  files: string[];
  /** One sentence for the person. */
  why: string;
}

function git(root: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}) {
  return spawnSync('git', hardenGitArgs([...NO_HOOKS, '-C', root, ...args]), {
    encoding: 'utf8',
    input: options.input,
    env: scrubbedChildEnv(process.env, { ...HARDENED_GIT_ENV, ...(options.env ?? {}) }),
    maxBuffer: 64 * 1024 * 1024,
  });
}

function out(root: string, args: string[]): string {
  return (git(root, args).stdout ?? '').trim();
}

function subjectOf(name: string, runId: string, verb: 'Undo' | 'Redo'): string {
  return `${verb} workflow /${name} ${runId}`;
}

/** The newest undo or redo commit of this run, read from the history: `undone` when the newest one is an undo. */
export function workflowUndoState(root: string, name: string, runId: string): 'undone' | 'active' {
  const log = out(root, ['log', '--format=%s', '-n', '5000', 'HEAD']).split('\n');
  const undo = subjectOf(name, runId, 'Undo');
  const redo = subjectOf(name, runId, 'Redo');
  for (const subject of log) {
    if (subject === undo) return 'undone';
    if (subject === redo) return 'active';
  }
  return 'active';
}

function commitOf(root: string, name: string, runId: string, verb: 'Undo' | 'Redo'): string | undefined {
  const wanted = subjectOf(name, runId, verb);
  const found = out(root, ['log', '--format=%H%x1f%s', '-n', '5000', 'HEAD'])
    .split('\n')
    .map((line) => line.split('\x1f'))
    .find((parts) => parts[1] === wanted);
  return found?.[0];
}

/** The merge commits of the run's branches, found on the first-parent history after the run started, newest first. */
function mergeCommitsFor(root: string, branches: string[], since: number): Array<{ branch: string; sha: string }> {
  const log = out(root, ['log', '--first-parent', '--merges', '--format=%H%x1f%ct%x1f%s', 'HEAD']).split('\n').filter(Boolean);
  const found: Array<{ branch: string; sha: string }> = [];
  for (const branch of [...new Set(branches)]) {
    const subject = `Merge ${branch}`;
    for (const line of log) {
      const [sha, seconds, text] = line.split('\x1f');
      if (text !== subject || !sha) continue;
      // The commit time is in whole seconds: a merge in the same second as the start still counts.
      if (Number(seconds) * 1000 + 999 < since) continue;
      found.push({ branch, sha });
      break;
    }
  }
  return found;
}

interface Patch {
  sha: string;
  files: string[];
  text: string;
}

/** The change one commit made against its first parent, as a patch. Empty changes are dropped. */
function patchOf(root: string, sha: string): Patch | null {
  const files = out(root, ['diff', '--name-only', `${sha}^1`, sha]).split('\n').filter(Boolean);
  if (!files.length) return null;
  const text = git(root, ['diff', '--binary', `${sha}^1`, sha]).stdout ?? '';
  return { sha, files, text };
}

/**
 * Reverts the commits (newest first, as given) by reading their patches and applying them in reverse. The check is made
 * against the committed content first (so a later commit that changed the same lines is caught), then against the working
 * tree. Only then is the revert committed, with a commit made from a temporary index that starts from HEAD.
 */
function revertCommits(root: string, shas: string[], subject: string, body: string[]): WorkflowUndoResult {
  const patches = shas.map((sha) => patchOf(root, sha)).filter((item): item is Patch => item !== null);
  if (!patches.length) return { status: 'nothing', files: [], why: 'Nothing to undo: the run made no change to the project.' };
  const oldHead = out(root, ['rev-parse', 'HEAD']);
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-undo-index-'));
  const indexEnv = { GIT_INDEX_FILE: path.join(workDir, 'index') };
  try {
    if (git(root, ['read-tree', 'HEAD'], { env: indexEnv }).status !== 0) return failed('the project index could not be read');

    // 1. Against the committed content: a later commit that changed the same lines makes the revert fail here.
    for (const patch of patches) {
      const applied = git(root, ['apply', '--cached', '-R'], { input: patch.text, env: indexEnv });
      if (applied.status !== 0) {
        return { status: 'refused', files: patch.files, why: `These files were changed after this run, on the same lines, so nothing was undone: ${patch.files.join(', ')}. Undo or keep those changes by hand.` };
      }
    }

    // 2. Against the working tree: the person's own uncommitted changes must not block the revert of other lines.
    for (const patch of patches) {
      const checked = git(root, ['apply', '-R', '--check'], { input: patch.text });
      if (checked.status !== 0) {
        return { status: 'refused', files: patch.files, why: `The working copy of these files changed, so nothing was undone: ${patch.files.join(', ')}.` };
      }
    }

    // 3. Apply to the working tree, one patch after another. A failure puts back what was already applied.
    const appliedNow: Patch[] = [];
    for (const patch of patches) {
      const done = git(root, ['apply', '-R'], { input: patch.text });
      if (done.status !== 0) {
        for (const undone of appliedNow.reverse()) git(root, ['apply'], { input: undone.text });
        return { status: 'failed', files: patch.files, why: `Nothing was undone: ${patch.files.join(', ')} could not be changed. The files are as they were.` };
      }
      appliedNow.push(patch);
    }

    // 4. Commit exactly those reverts, on top of HEAD, and move the branch with a check that HEAD did not move.
    const tree = (git(root, ['write-tree'], { env: indexEnv }).stdout ?? '').trim();
    const message = [subject, '', ...body].join('\n');
    const commitMade = git(root, [...IDENTITY, 'commit-tree', tree, '-p', oldHead, '-m', message], { env: indexEnv });
    const commit = (commitMade.stdout ?? '').trim();
    if (commitMade.status !== 0 || !commit) return failed('the undo commit could not be made');
    if (git(root, ['update-ref', '-m', subject, 'HEAD', commit, oldHead]).status !== 0) return failed('the project moved while the undo was made, so nothing was committed');

    // 5. The index keeps the run's files in step with the new HEAD, unless the person staged their own change there.
    const files = [...new Set(patches.flatMap((item) => item.files))];
    for (const file of files) {
      // A file the person has staged their own change in keeps its staged entry, so their staging is never overwritten.
      const stagedBlob = out(root, ['rev-parse', '--verify', '--quiet', `:${file}`]);
      const headBlob = out(root, ['rev-parse', '--verify', '--quiet', `${oldHead}:${file}`]);
      if (stagedBlob !== headBlob) continue;
      const entry = (git(root, ['ls-files', '-s', '--', file], { env: indexEnv }).stdout ?? '').trim();
      if (!entry) git(root, ['update-index', '--force-remove', '--', file]);
      else {
        const [mode, blob] = entry.split(/\s+/);
        git(root, ['update-index', '--cacheinfo', `${mode},${blob},${file}`]);
      }
    }
    return { status: 'undone', commit, files, why: `Undone: ${files.join(', ')}.` };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function failed(why: string): WorkflowUndoResult {
  return { status: 'failed', files: [], why: `Nothing was undone: ${why}.` };
}

/** The recorded merge commits that are still in the project's history, newest first. A commit that is not there is left out. */
function recordedMerges(root: string, nodes: NodeRecord[]): Array<{ branch: string; sha: string }> {
  const listed = nodes.filter((node) => typeof node.mergeCommit === 'string' && node.mergeCommit.length > 0);
  const order = out(root, ['rev-list', '--first-parent', 'HEAD']).split('\n');
  const found: Array<{ branch: string; sha: string }> = [];
  for (const node of listed) {
    const sha = node.mergeCommit!;
    if (git(root, ['merge-base', '--is-ancestor', sha, 'HEAD']).status !== 0) continue;
    found.push({ branch: node.branch ?? '', sha });
  }
  const position = (sha: string) => {
    const index = order.indexOf(sha);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return found.sort((a, b) => position(a.sha) - position(b.sha));
}

function insideRoot(root: string, file: string): string | null {
  const target = path.resolve(root, file);
  return target.startsWith(`${path.resolve(root)}${path.sep}`) ? target : null;
}

function readWorking(root: string, file: string): string | null {
  const target = insideRoot(root, file);
  if (!target) return null;
  try {
    return readFileSync(target, 'utf8');
  } catch {
    return null;
  }
}

function showAt(root: string, ref: string, file: string): string | null {
  const shown = git(root, ['show', `${ref}:${file}`]);
  return shown.status === 0 ? (shown.stdout ?? '') : null;
}

/**
 * Nothing was committed for this run, but its files may be in the working copy as the branch left them. Those files go back
 * to their HEAD text, and only when they still match the branch exactly. A file that differs from both is the person's and
 * is named, not touched.
 */
function restoreUncommitted(root: string, nodes: NodeRecord[]): WorkflowUndoResult | null {
  const plans: Array<{ file: string; headText: string | null }> = [];
  for (const node of nodes) {
    if (node.state !== 'done' || !node.branch || node.mergeCommit) continue;
    for (const file of node.changedFiles ?? []) {
      const working = readWorking(root, file);
      const headText = showAt(root, 'HEAD', file);
      if (working === headText) continue;
      if (working !== showAt(root, node.branch, file)) {
        return { status: 'refused', files: [file], why: `${file} changed after this run, so nothing was restored. Undo or keep those changes by hand.` };
      }
      plans.push({ file, headText });
    }
  }
  if (!plans.length) return null;
  for (const plan of plans) {
    const target = insideRoot(root, plan.file);
    if (!target) continue;
    if (plan.headText === null) rmSync(target, { force: true });
    else writeFileSync(target, plan.headText, 'utf8');
  }
  const files = plans.map((plan) => plan.file);
  return { status: 'undone', files, why: `Restored ${files.join(', ')} to their text before the run.` };
}

/**
 * Undo for one finished run: takes back its merges. Each merge is the commit the run recorded on its node; a run recorded
 * before that was kept falls back to the merge commits found by their subject. Refuses and names the files when a later change
 * touched the same lines. With no commit at all, the files the run left in the working copy are restored.
 */
export function undoWorkflowRun(root: string, runsDir: string, runId: string): WorkflowUndoResult {
  const loaded = loadRun(runsDir, runId);
  if (!loaded) return { status: 'failed', files: [], why: 'That workflow run was not found.' };
  const { run, nodes } = loaded;
  if (workflowUndoState(root, run.workflow, runId) === 'undone') {
    return { status: 'already', files: [], why: `/${run.workflow} is already undone. Send /redo-workflow ${runId} to put it back.` };
  }
  const records = [...nodes.values()];
  const hasRecorded = records.some((node) => typeof node.mergeCommit === 'string' && node.mergeCommit.length > 0);
  const merges = hasRecorded
    ? recordedMerges(root, records)
    : mergeCommitsFor(root, records.map((node) => node.branch).filter((branch): branch is string => typeof branch === 'string' && branch.length > 0), run.startedAt);
  if (merges.length) {
    const body = merges.map((item) => `Reverts the merge of ${item.branch} (${item.sha}).`);
    const result = revertCommits(root, merges.map((item) => item.sha), subjectOf(run.workflow, runId, 'Undo'), body);
    return result.status === 'undone' ? { ...result, why: `Undone /${run.workflow}: ${result.files.join(', ')}.` } : result;
  }
  const restored = restoreUncommitted(root, records);
  if (restored) return restored.status === 'undone' ? { ...restored, why: `Undone /${run.workflow}. ${restored.why}` } : restored;
  return { status: 'nothing', files: [], why: `Nothing from /${run.workflow} is in the project to undo.` };
}

/** Undo of the undo: puts the run's merges back. Only available once the run has been undone. */
export function redoWorkflowRun(root: string, runsDir: string, runId: string): WorkflowUndoResult {
  const loaded = loadRun(runsDir, runId);
  if (!loaded) return { status: 'failed', files: [], why: 'That workflow run was not found.' };
  const name = loaded.run.workflow;
  if (workflowUndoState(root, name, runId) !== 'undone') return { status: 'already', files: [], why: `/${name} is not undone, so there is nothing to put back.` };
  const undoSha = commitOf(root, name, runId, 'Undo');
  if (!undoSha) return { status: 'nothing', files: [], why: `No undo of /${name} was found in the project.` };
  const result = revertCommits(root, [undoSha], subjectOf(name, runId, 'Redo'), [`Reverts the undo (${undoSha}).`]);
  return result.status === 'undone' ? { ...result, status: 'redone', why: `Put back /${name}: ${result.files.join(', ')}.` } : result;
}
