import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { type ToolCall } from '@/lib/agent/providers';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { formatAutonomyBlockedToolMessage } from '../autonomyPolicy';
import { activeProjectRoots } from '../worktreeCleanup';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { addWorktree, dependencyLinks, handOffWorktree, ignoredLeftBehind, ignoredNote, isHeldWorktree, removeWorktree, unsavedCommits, worktreePath } from '../worktreeManager';
import { describeExcluded, planCommit } from '../commitSafety';
import { canonical, noteCommitted, noteConversationChanges, planRecordedCommit, repositoryOf } from '../conversationRecord';
import { clipHeadTail } from '../outputClip';
import { abortMerge, continueMerge, mergeBranch, mergeStatus, mergeTouchedPaths, type ConflictFile, type MergeOutcome } from '../branchMerge';
import { asExternalData, failedRunLog, FAILING_CONCLUSIONS, parsePullRequestUrl, pullRequestUrlFrom, readSnapshot, replyToThread, runIdFromUrl, type PullRequestSnapshot } from '../pullRequests/github';
import { openPullRequestRecord } from '../pullRequests/watcher';
import { git, runValidationMatrix } from './readTools';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { runCwdChangedHooks, runWorktreeCreateHooks, runWorktreeRemoveHooks } from '../userHooks';
import { renameConversation } from '../conversationList';
import { str } from './shared';
import type { ToolHost } from './host';
import { settleQueue } from '../mergeQueue';

/**
 * A commit or a push runs the project's own hooks (lint, types, tests), which take minutes in a real project. At 30 s git was stopped
 * in the middle of them and the change was never committed (found 1 Jan 2027).
 */
const HOOKS_MS = 10 * 60_000;

/**
 * The write gate shared by the git tools: a refusal is returned, an approval is parked, and null means it may run.
 * `registryName` is the permission the call is judged by: git_commit keeps the shell's, the newer tools have their own.
 */
async function gateWrite(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
  reason: string,
  registryName: string = call.name,
): Promise<ToolExecutionResult | null> {
  const decision = host.decide(registryName, ctx.autonomy);
  if (decision.permission === 'blocked')
    return {
      refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
      content: formatAutonomyBlockedToolMessage(call.name, ctx.autonomy, decision.reason),
      isError: true,
    };
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(call, ctx, call.name, decision.reason || reason);
    if (parked) return parked;
  }
  return null;
}

/** Files the caller named for a commit. Null when none were named. Option-looking names are refused. */
function namedFiles(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const files = value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
  return files.length ? files : null;
}

export async function gitCommit(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const message = str(call.input.message);
  if (!message) return { content: 'git_commit requires message.', isError: true };
  const parked = await gateWrite(host, call, ctx, 'Commit the current changes.', 'run_command');
  if (parked) return parked;
  const probe = await git(host, ['rev-parse', '--is-inside-work-tree'], ctx, { requireRepo: true });
  if (probe.isError) return probe;
  const style = commitStyleProblem(ctx.root, message);
  if (style) return { content: style, isError: true, recoverable: true };
  const named = namedFiles(call.input.files);
  if (named?.some((file) => file.startsWith('-'))) return { content: 'git_commit: a file name cannot start with "-".', isError: true };
  // The record is brought up to date first, so files this conversation changed a moment ago are in it.
  await noteConversationChanges(ctx.root, ctx.sessionId || ctx.runId, ctx.ledger);
  // Without names, an ordinary commit takes only what this conversation changed. A merge, or the person's whole-folder request, takes all.
  if (!named && !mergeInProgress(ctx.root) && !(call.input.all === true && WHOLE_FOLDER_REQUEST.test(ctx.userRequest ?? ''))) return commitOwnWork(host, ctx, message);
  // Files the caller names are committed as given; otherwise secret-looking files are left out and named back.
  const plan = planCommit(ctx.root, named ? { explicit: named } : {});
  if (plan.error) return { content: `Could not read the changes: ${plan.error}`, isError: true, recoverable: true };
  const note = describeExcluded(plan.excluded);
  if (!plan.files.length) return { content: note || 'Nothing to commit: no file has changed.', isError: true, recoverable: true };
  const staged = await git(host, ['add', '-A', '--', ...plan.files], ctx, { requireRepo: true });
  if (staged.isError) return staged;
  // During a merge, git refuses a partial commit, so the merge is finished by committing what is staged.
  const merging = mergeInProgress(ctx.root);
  const committed = await git(host, merging ? ['commit', '-m', message] : ['commit', '-m', message, '--only', '--', ...plan.files], ctx, { requireRepo: true, timeoutMs: HOOKS_MS });
  return note ? { ...committed, content: `${committed.content}\n${note}` } : committed;
}

function mergeInProgress(root: string): boolean {
  return spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: root }).status === 0;
}

/**
 * The person asks for the whole folder only in words that say what is committed: "commit everything", "commit all my changes",
 * "commit the lot". "Fix all the failing tests, then commit" and "commit all the failing test fixes" do not.
 */
export const WHOLE_FOLDER_REQUEST = /\bcommit\s+(?:everything|the\s+lot|all(?:\s+(?:of\s+)?(?:my|our|the|these|those|it)(?:\s+(?:changes|work|edits|files|of\s+it))?)?)(?:\s+in\s+(?:the\s+|this\s+)?(?:folder|project|repo|repository|directory))?(?:\s+now)?\s*[.!?]?\s*$/im;

/**
 * The ordinary commit: the files this conversation changed, in each folder that holds them. Anything else changed is left out
 * and named, so the person sees it. Nothing asks.
 */
async function commitOwnWork(host: ToolHost, ctx: CodeAgentContext, message: string): Promise<ToolExecutionResult> {
  const sessionId = ctx.sessionId || ctx.runId;
  const plan = await planRecordedCommit(ctx.root, sessionId, [ctx.root, ...(ctx.extraDirs ?? [])]);
  if (plan.error) return { content: `Could not read the changes: ${plan.error}`, isError: true, recoverable: true };
  const notes = [describeLeftOut(plan.leftOut, ctx.root), describeExcluded(plan.excluded)].filter(Boolean).join('\n');
  if (!plan.groups.length) {
    // Nothing of this conversation's: the changes are someone else's (often the person's own work). Said plainly, so the next
    // step can name them in files and succeed.
    if (plan.leftOut.length) {
      return { content: `Nothing of this conversation's is left to commit. These changed files are not its own work, so they were not committed. If the person asked you to commit their changes, call git_commit again and list these files in files.\n${notes}` };
    }
    return { content: notes ? `No change of this conversation is left to commit.\n${notes}` : 'Nothing to commit: no file has changed.', isError: true, recoverable: true };
  }
  const rootRepo = await repositoryOf(ctx.root);
  const outputs: string[] = [];
  for (const group of plan.groups) {
    let step: ToolExecutionResult;
    if (group.repo === rootRepo) {
      // The project's own folder: paths relative to it, and the same git helper (and transcript) as every other commit.
      const rel = group.files.map((file) => path.relative(canonical(ctx.root), path.join(group.repo, file)));
      const staged = await git(host, ['add', '-A', '--', ...rel], ctx, { requireRepo: true });
      if (staged.isError) return staged;
      step = await git(host, ['commit', '-m', message, '--only', '--', ...rel], ctx, { requireRepo: true, timeoutMs: HOOKS_MS });
    } else {
      // An added folder that is its own repository: committed there, with the same message.
      const staged = spawnSync('git', ['add', '-A', '--', ...group.files], { cwd: group.repo, encoding: 'utf8' });
      if (staged.status !== 0) return { content: `Could not stage in ${group.repo}: ${(staged.stderr || '').split('\n')[0]}`, isError: true, recoverable: true };
      // Not the synchronous call: this folder's hooks may take minutes, and the whole app would stand still for them.
      step = await new Promise((resolve) => {
        execFile('git', ['commit', '-m', message, '--only', '--', ...group.files], { cwd: group.repo, timeout: HOOKS_MS, maxBuffer: 16 * 1024 * 1024, signal: ctx.signal }, (error, stdout, stderr) => {
          resolve({ content: `${stdout}${stderr}`.trim() || error?.message || '(no output)', isError: Boolean(error) });
        });
      });
      if (step.isError) step.content = `Commit in ${group.repo} failed: ${step.content}`;
    }
    if (step.isError) return { ...step, content: notes ? `${step.content}\n${notes}` : step.content };
    await noteCommitted(ctx.root, sessionId, group.repo, group.files);
    outputs.push(step.content);
  }
  return { content: notes ? `${outputs.join('\n')}\n${notes}` : outputs.join('\n') };
}

/** The paths left out, shown relative to the project; a file in an added folder keeps its full path, which names the folder. */
function describeLeftOut(left: ReadonlyArray<{ path: string; why: string }>, root: string): string {
  if (!left.length) return '';
  const shown = left.map((item) => {
    const relative = path.relative(canonical(root), item.path);
    return `${relative.startsWith('..') ? item.path : relative} (${item.why})`;
  });
  return `Left out: ${shown.join('; ')}. To commit one on purpose, name it in files.`;
}

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: /;

/** When recent commits use Conventional Commits, a new message has to as well. */
function commitStyleProblem(root: string, message: string): string | null {
  const recent = (spawnSync('git', ['log', '-12', '--format=%s'], { cwd: root, encoding: 'utf8' }).stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const conventional = recent.filter((subject) => CONVENTIONAL.test(subject));
  if (conventional.length < 3 || CONVENTIONAL.test(message.split('\n')[0] ?? '')) return null;
  return `This repository's recent commits use Conventional Commits, such as "${conventional[0]}". Write the message that way, for example "fix: keep the last item". Nothing was committed.`;
}

function currentBranch(root: string): string {
  return spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? '';
}

/** The default branch: the remote's own default when it is known, otherwise main or master. */
function isDefaultBranch(root: string, branch: string): boolean {
  const remoteDefault = spawnSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim().replace(/^origin\//, '');
  return branch === 'main' || branch === 'master' || (!!remoteDefault && branch === remoteDefault);
}

/** A branch name from the pull request's title, so the branch says what it holds. */
function branchSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'change';
}

export async function createPullRequest(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const decision = host.decide('run_command', ctx.autonomy);
  if (decision.permission === 'blocked')
    return {
      refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
      content: formatAutonomyBlockedToolMessage(
        'create_pull_request',
        ctx.autonomy,
        decision.reason,
      ),
      isError: true,
    };
  // Publishing is high risk (spec: approval gated). Only full access skips the question; every other level
  // needs the user to approve this exact call, and that approval is what authorises the push below.
  if (ctx.autonomy !== 'full_access_local' || decision.permission === 'approval_required') {
    const parked = await host.parkApproval(
      call,
      ctx,
      'create_pull_request',
      decision.permission === 'approval_required' ? decision.reason : 'Pushing the branch and opening a pull request publishes your work.',
    );
    if (parked) return parked;
  }
  // The default branch is never pushed as a pull request's branch: the request goes from a branch of its own.
  const here = currentBranch(ctx.root);
  if (here === 'HEAD' || isDefaultBranch(ctx.root, here)) {
    const title = str(call.input.title);
    const fresh = `codoptic/${branchSlug(title)}-${Date.now().toString(36)}`;
    const made = spawnSync('git', ['checkout', '-q', '-b', fresh], { cwd: ctx.root, encoding: 'utf8' });
    if (made.status !== 0) {
      return { content: `Could not make a branch for the pull request, so nothing was pushed: ${(made.stderr || '').split('\n')[0]}`, isError: true, recoverable: true };
    }
  }
  return git(host, ['push', '-u', 'origin', 'HEAD'], ctx, { allowRisky: true, requireRepo: true, timeoutMs: HOOKS_MS }).then(async (push) => {
    if (push.isError) return push;
    const title = str(call.input.title);
    const body = str(call.input.body);
    return ctx.terminal
      .run(
        {
          kind: 'shell',
          command: 'gh',
          args: ['pr', 'create', '--title', title, '--body', body || title],
          cwd: ctx.root,
          reason: 'Create pull request.',
          timeoutMs: 60_000,
        },
        ctx.root,
        ctx.signal,
      )
      .then(async (result) => {
        // A pull request Codoptic opened is watched: its checks and review comments come back to this conversation.
        const url = result.status === 'passed' ? pullRequestUrlFrom(result.output) : null;
        const where = url ? parsePullRequestUrl(url) : null;
        if (url && where) {
          await openPullRequestRecord({
            url,
            owner: where.owner,
            repo: where.repo,
            number: where.number,
            title,
            branch: currentBranch(ctx.root),
            projectRoot: ctx.mainRoot ?? ctx.root,
            projectName: ctx.projectId || ctx.root.split('/').pop() || 'project',
            sessionId: ctx.sessionId,
            runId: ctx.runId,
          }).catch(() => undefined);
        }
        return {
          content: result.output || 'gh pr create completed.',
          // 'skipped' means the command never ran (blocked, needs approval, cancelled): not a success.
          isError: result.status !== 'passed',
        };
      });
  });
}

const PULL_REQUEST_NUMBER = /^#?(\d+)$/;

/** pull_request_status: state, merge conflicts, checks and unresolved review threads. Read only. */
export async function pullRequestStatus(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const wanted = str(call.input.number).trim();
  const target = wanted ? PULL_REQUEST_NUMBER.exec(wanted)?.[1] : undefined;
  if (wanted && !target) return { content: 'pull_request_status: number must be a pull request number.', isError: true };
  const look = await readSnapshot(ctx.root, target);
  if (!look.ok) return { content: look.message, isError: true, recoverable: true };
  return { content: formatStatus(look.snapshot) };
}

function formatStatus(snapshot: PullRequestSnapshot): string {
  const failing = snapshot.checks.filter((check) => FAILING_CONCLUSIONS.has(check.conclusion));
  const pending = snapshot.checks.filter((check) => check.conclusion === '').length;
  const passing = snapshot.checks.length - failing.length - pending;
  const open = snapshot.threads.filter((thread) => !thread.resolved);
  const lines = [
    `Pull request #${snapshot.number} "${snapshot.title}" is ${snapshot.state.toLowerCase()} from branch ${snapshot.branch} (${snapshot.url}).`,
    `Merge: ${snapshot.mergeable.toLowerCase()}. Review: ${snapshot.reviewDecision ? snapshot.reviewDecision.toLowerCase() : 'none yet'}.`,
    `Checks: ${passing} passing, ${failing.length} failing, ${pending} running.`,
  ];
  for (const check of failing) lines.push(`- Failing: "${check.name}" (${check.conclusion})${runIdFromUrl(check.url) ? `, run ${runIdFromUrl(check.url)}` : ''}`);
  lines.push(`Unresolved review threads: ${open.length}.`);
  for (const thread of open) {
    const place = `${thread.path}${thread.line ? `:${thread.line}` : ''}`;
    lines.push(`- Thread ${thread.id} on ${place}:\n${asExternalData(`${thread.author}: ${thread.body.slice(0, 1_500)}`, 'review_comment')}`);
  }
  return lines.join('\n');
}

const LOG_SHOWN = 12_000;

/** check_logs: the failing part of one Actions run. The whole log is kept as an artifact; the reply shows its head and tail. */
export async function checkLogs(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const check = str(call.input.check).trim();
  let runId = str(call.input.run).trim();
  if (!check && !runId) return { content: 'check_logs needs check (a check name from pull_request_status) or run (a run id).', isError: true };
  if (!runId) {
    const look = await readSnapshot(ctx.root);
    if (!look.ok) return { content: look.message, isError: true, recoverable: true };
    const found = look.snapshot.checks.find((item) => item.name.toLowerCase() === check.toLowerCase());
    const id = found ? runIdFromUrl(found.url) : null;
    if (!id) return { content: `No GitHub Actions run was found for check "${check}". Name a check from pull_request_status, or give its run id.`, isError: true, recoverable: true };
    runId = id;
  }
  if (!/^\d+$/.test(runId)) return { content: 'check_logs: run must be a run id.', isError: true };
  const log = await failedRunLog(ctx.root, runId);
  if (!log.ok) return { content: log.message, isError: true, recoverable: true };
  const text = log.stdout.trim() || '(The log has no failed steps.)';
  const artifact = await writeAgentArtifact({ projectRoot: ctx.root, runId: ctx.runId, kind: 'terminal_log', content: text, summary: `Failed steps of Actions run ${runId}` });
  ctx.artifacts.set(artifact.artifactId, artifact);
  return { content: `Failed steps of run ${runId}. The full log is kept as ${artifact.artifactId} (read_artifact):\n${asExternalData(clipHeadTail(text, LOG_SHOWN, artifact.artifactId), 'ci_log')}` };
}

/** reply_to_review: answers a review thread on GitHub, and resolves it when asked. Outward-facing, so it needs approval. */
export async function replyToReview(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const thread = str(call.input.thread).trim();
  const text = str(call.input.text).trim();
  if (!thread || !text) return { content: 'reply_to_review needs thread (its id from pull_request_status) and text.', isError: true };
  const resolve = call.input.resolve === true;
  const parked = await gateWrite(host, call, ctx, `Reply in a review thread on GitHub${resolve ? ' and resolve it' : ''}.`);
  if (parked) return parked;
  const result = await replyToThread(ctx.root, thread, text, resolve);
  if (!result.ok) return { content: result.message, isError: true, recoverable: true };
  return { content: resolve ? 'Replied in the review thread and resolved it.' : 'Replied in the review thread.' };
}

function conflictText(files: ConflictFile[]): string {
  return files
    .map((file) => {
      const blocks = file.blocks.map((block, index) => `Block ${index + 1}, the current branch:\n${block.current}\nBlock ${index + 1}, the common ancestor:\n${block.base}\nBlock ${index + 1}, the incoming branch:\n${block.incoming}`);
      const more = file.blockCount > file.blocks.length ? `\n(${file.blockCount - file.blocks.length} more conflicts in this file)` : '';
      return `- ${file.path}\n${blocks.join('\n')}${more}`;
    })
    .join('\n');
}

function formatMerge(outcome: MergeOutcome, branch: string): { content: string; isError: boolean } {
  switch (outcome.status) {
    case 'merged': {
      const swept = outcome.swept.length ? ` Removed copies that were finished: ${outcome.swept.join(', ')}.` : '';
      return { content: `Merged ${branch}. ${outcome.files.length} file${outcome.files.length === 1 ? '' : 's'} changed: ${outcome.files.join(', ') || 'none'}.${swept}`, isError: false };
    }
    case 'up_to_date':
      return { content: `Nothing to merge: ${branch} is already in this branch.`, isError: false };
    case 'refused':
      return { content: outcome.why, isError: true };
    case 'conflict':
      if (outcome.kept)
        return {
          content: `Merging ${branch} has conflicts in ${outcome.files.map((file) => file.path).join(', ')}. The merge is still open. Edit each file to settle its conflict markers, then call merge_state with action continue to finish the merge (load_tools adds it when it is not listed).\n${conflictText(outcome.files)}`,
          isError: false,
        };
      return {
        content: `Merging ${branch} would conflict in ${outcome.files.map((file) => file.path).join(', ')}. Nothing was changed: the merge was stopped. Call merge_branch with resolve true to keep the merge open and settle it.\n${conflictText(outcome.files)}`,
        isError: true,
      };
  }
}

/**
 * merge_state: works on an open merge. status lists each conflict; continue commits once the files are settled and the
 * checks pass; abort puts the branch back as it was. Continue and abort ask the same approval as merge_branch.
 */
export async function mergeStateTool(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const action = str(call.input.action).trim();
  if (action === 'status') {
    const status = mergeStatus(ctx.root);
    if (!status.open) return { content: 'No merge is open in this project.' };
    return { content: `A merge is open with conflicts in ${status.files.map((file) => file.path).join(', ') || 'no files'}. Edit each file to settle it, then call merge_state with action continue, or abort.\n${conflictText(status.files)}` };
  }
  if (action !== 'continue' && action !== 'abort') return { content: 'merge_state requires action: status, continue or abort.', isError: true };
  const parked = await gateWrite(host, call, ctx, action === 'continue' ? 'Commit the open merge.' : 'Abort the open merge and restore the branch.', 'merge_branch');
  if (parked) return parked;
  if (action === 'abort') {
    const aborted = abortMerge(ctx.root);
    return aborted.ok ? { content: 'Aborted the merge. The branch is back as it was before the merge.' } : { content: aborted.reason, isError: true, recoverable: true };
  }
  // The project's own checks run on the merged files before anything is committed.
  const outcome = await continueMerge(ctx.root, async () => {
    const result = await runValidationMatrix(host, { ...call, input: { changedPaths: mergeTouchedPaths(ctx.root) } }, ctx);
    return { ok: !result.isError && !result.refused, output: result.content };
  }, [...ctx.ledger.keys()]);
  if (outcome.ok) settleQueue(ctx.root);
  return outcome.ok ? { content: `Committed the merge as ${outcome.commit}. The checks pass.` } : { content: outcome.reason, isError: true, recoverable: true };
}

/** merge_branch: brings a helper's or run copy's branch into the checked-out branch. Refuses on a dirty tree. */
export async function mergeBranchTool(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const branch = str(call.input.branch).trim();
  if (!branch) return { content: 'merge_branch requires branch.', isError: true };
  const parked = await gateWrite(host, call, ctx, `Merge ${branch} into this checkout.`);
  if (parked) return parked;
  const inUse = await activeProjectRoots();
  const outcome = mergeBranch(ctx.root, branch, { resolve: call.input.resolve === true, inUse });
  if (outcome.status === 'merged' || outcome.status === 'up_to_date') settleQueue(ctx.root);
  return formatMerge(outcome, branch);
}

const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WORKTREE_REF = /^[A-Za-z0-9._/~^@{}+-]+$/;

function worktreeId(value: unknown): string | null {
  const id = str(value).trim();
  if (!WORKTREE_ID.test(id) || id.startsWith('helper-')) return null;
  return id;
}

/** The repository this run's worktrees belong to: the folder left behind when the run entered one. */
function worktreeRepo(ctx: CodeAgentContext): string {
  return ctx.worktreeHome ?? ctx.root;
}

function helperWorktreeBlock(ctx: CodeAgentContext): ToolExecutionResult | null {
  return ctx.isSubagent ? { content: 'A helper cannot make, enter, leave or remove a worktree. The main run owns worktrees.', isError: true, recoverable: true } : null;
}

/** Make a detached worktree of this repository under the project's state folder. */
export async function worktreeCreate(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const id = worktreeId(call.input.id ?? call.input.name);
  if (!id) return { content: 'worktree_create id must be letters, digits, "-" or "_", and must not start with helper-.', isError: true, recoverable: true };
  const blocked = helperWorktreeBlock(ctx);
  if (blocked) return blocked;
  const rawRef = str(call.input.ref).trim() || 'HEAD';
  if (rawRef.startsWith('-') || rawRef.includes(':') || !WORKTREE_REF.test(rawRef)) {
    return { content: 'worktree_create ref must be a commit name, not a flag or a path.', isError: true, recoverable: true };
  }
  const parked = await gateWrite(host, call, ctx, `Make a worktree named ${id}.`);
  if (parked) return parked;
  const repo = worktreeRepo(ctx);
  try {
    if (existsSync(worktreePath(repo, id))) return { content: `A worktree named ${id} already exists.`, isError: true, recoverable: true };
  } catch (error) {
    return { content: error instanceof Error ? error.message : 'Invalid worktree id.', isError: true, recoverable: true };
  }
  const made = addWorktree(repo, id, rawRef);
  if (made.ok) void runWorktreeCreateHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, id, path: made.path }).catch(() => undefined);
  return made.ok
    ? { content: `Made worktree ${id} at ${made.path}. Call worktree_enter or session_move with that id to work in it. The project folder stays as it is until then.` }
    : { content: made.output.trim() || `Could not make worktree ${id}.`, isError: true, recoverable: true };
}

/** Move this run into a worktree it made, so later reads, edits and commands use that folder. */
export async function worktreeEnter(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const id = worktreeId(call.input.id ?? call.input.name);
  if (!id) return { content: 'worktree_enter id must be letters, digits, "-" or "_", and must not start with helper-.', isError: true, recoverable: true };
  const blocked = helperWorktreeBlock(ctx);
  if (blocked) return blocked;
  if (ctx.worktreeHome) return { content: 'This run is already in a worktree. Call worktree_leave before entering another.', isError: true, recoverable: true };
  const parked = await gateWrite(host, call, ctx, `Work in the worktree named ${id}.`);
  if (parked) return parked;
  let dest: string;
  try {
    dest = worktreePath(ctx.root, id);
  } catch (error) {
    return { content: error instanceof Error ? error.message : 'Invalid worktree id.', isError: true, recoverable: true };
  }
  if (!existsSync(dest)) return { content: `There is no worktree named ${id}. Make it with worktree_create first.`, isError: true, recoverable: true };
  const previous = ctx.root;
  ctx.worktreeHome = ctx.root;
  ctx.worktreeId = id;
  ctx.root = dest;
  ctx.shellCwd = undefined;
  void runCwdChangedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, cwd: dest, previous }).catch(() => undefined);
  return { content: `This run now works in worktree ${id}. Call worktree_leave to return to the folder it left.` };
}

/** Re-enter a worktree a paused conversation was in. No approval: the person already allowed the enter. */
export function resumeEnteredWorktree(ctx: CodeAgentContext, id: string): boolean {
  if (ctx.worktreeHome || ctx.isSubagent) return false;
  try {
    const dest = worktreePath(ctx.root, id);
    if (!existsSync(dest)) return false;
    const previous = ctx.root;
    ctx.worktreeHome = ctx.root;
    ctx.worktreeId = id;
    ctx.root = dest;
    ctx.shellCwd = undefined;
    void runCwdChangedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, cwd: dest, previous }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save the entered worktree on a branch and return to the folder the run left. A worktree with no changes is removed.
 * If the save fails, the run stays in the worktree so the files are not lost.
 */
export function finishEnteredWorktree(ctx: CodeAgentContext): string | null {
  if (!ctx.worktreeHome) return null;
  const home = ctx.worktreeHome;
  const id = ctx.worktreeId || path.basename(ctx.root);
  const handed = handOffWorktree(home, id, `codoptic/agent-${id}`, `Worktree ${id}`);
  if (handed.problem && !handed.branch) return handed.problem;
  const previous = ctx.root;
  ctx.root = home;
  ctx.worktreeHome = undefined;
  ctx.worktreeId = undefined;
  ctx.shellCwd = undefined;
  void runCwdChangedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, cwd: home, previous }).catch(() => undefined);
  if (handed.problem) return `${handed.problem}${handed.branch ? ` Branch ${handed.branch} holds what could be saved.` : ''}`;
  if (handed.branch) return `Worktree ${id} is saved on branch ${handed.branch}. Merge it with merge_branch.`;
  return `Left worktree ${id}. It had no changes.`;
}

/** Return this run to the folder it left when it entered a worktree, saving any work on a branch. */
export async function worktreeLeave(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const blocked = helperWorktreeBlock(ctx);
  if (blocked) return blocked;
  if (!ctx.worktreeHome) return { content: 'This run is not in a worktree it entered.', isError: true, recoverable: true };
  const parked = await gateWrite(host, call, ctx, 'Leave the worktree and return to the folder this run came from.');
  if (parked) return parked;
  const note = finishEnteredWorktree(ctx);
  if (ctx.worktreeHome) return { content: note || 'Could not leave the worktree. The files are still there.', isError: true, recoverable: true };
  return { content: note || 'This run is back in the folder it left.' };
}

function sameFolder(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right);
}

/** Name this conversation. Helpers cannot, because the main run owns the name. */
export async function sessionRename(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  if (ctx.isSubagent) return { content: 'A helper cannot name the conversation. The main run owns it.', isError: true, recoverable: true };
  const title = str(call.input.title ?? call.input.name).trim();
  if (!title) return { content: 'session_rename needs a title.', isError: true, recoverable: true };
  if (title.length > 200) return { content: 'session_rename title must be at most 200 characters.', isError: true, recoverable: true };
  await renameConversation(ctx.sessionId, title);
  return { content: `Named this conversation: ${title}` };
}

/** Move this run into a worktree of this project, or back to the folder it left. */
export async function sessionMove(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const blocked = helperWorktreeBlock(ctx);
  if (blocked) return { ...blocked, content: 'A helper cannot move the session. The main run owns worktrees.' };
  const raw = str(call.input.directory ?? call.input.path ?? call.input.id).trim();
  if (!raw) return { content: 'session_move needs a directory: a worktree id, its folder, or the folder this run left.', isError: true, recoverable: true };
  const home = worktreeRepo(ctx);
  const named = worktreeId(raw);
  let target = named ? '' : (path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(ctx.root, raw));
  if (named) {
    try {
      target = worktreePath(home, named);
    } catch (error) {
      return { content: error instanceof Error ? error.message : 'Invalid worktree id.', isError: true, recoverable: true };
    }
  }
  if (sameFolder(ctx.root, target)) return { content: 'This run is already in that folder.' };
  if (sameFolder(home, target)) {
    if (!ctx.worktreeHome) return { content: 'This run is already in the project folder.' };
    return worktreeLeave(host, call, ctx);
  }
  let id = named;
  if (!id) {
    const trees = path.resolve(projectStatePath(home, 'worktrees'));
    const rel = path.relative(trees, path.resolve(target));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep)) id = worktreeId(rel);
  }
  if (!id) return { content: 'session_move only moves this run into a worktree of this project, or back to the folder it left.', isError: true, recoverable: true };
  if (ctx.worktreeHome) return { content: 'This run is already in a worktree. Move it back to the folder it left before entering another.', isError: true, recoverable: true };
  return worktreeEnter(host, { ...call, input: { ...call.input, id } }, ctx);
}

/** Remove a worktree this project made. A dirty one is kept unless force is true. A helper still at work, or one holding ignored run output, is never removed. */
export async function worktreeRemove(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const id = worktreeId(call.input.id ?? call.input.name);
  if (!id) return { content: 'worktree_remove id must be letters, digits, "-" or "_", and must not start with helper-.', isError: true, recoverable: true };
  const blocked = helperWorktreeBlock(ctx);
  if (blocked) return blocked;
  const parked = await gateWrite(host, call, ctx, `Remove the worktree named ${id}.`);
  if (parked) return parked;
  const repo = worktreeRepo(ctx);
  let dest: string;
  try {
    dest = worktreePath(repo, id);
  } catch (error) {
    return { content: error instanceof Error ? error.message : 'Invalid worktree id.', isError: true, recoverable: true };
  }
  if (!existsSync(dest)) return { content: `There is no worktree named ${id}.`, isError: true, recoverable: true };
  if (ctx.worktreeHome && ctx.root === dest) return { content: `This run is working in worktree ${id}. Call worktree_leave before removing it.`, isError: true, recoverable: true };
  if (isHeldWorktree(dest)) return { content: `Worktree ${id} is still held by a helper. Wait until that helper hands its work over.`, isError: true, recoverable: true };
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: dest, encoding: 'utf8' });
  if (dirty.status === 0 && dirty.stdout.trim() && call.input.force !== true) {
    return { content: `Worktree ${id} has uncommitted changes. Pass force true to remove it anyway.`, isError: true, recoverable: true };
  }
  const commits = unsavedCommits(dest);
  if (commits && call.input.force !== true) {
    return { content: `Worktree ${id} holds ${commits} ${commits === 1 ? 'commit' : 'commits'} that no branch keeps. Make a branch there first (git branch <name>), or pass force true to remove it anyway.`, isError: true, recoverable: true };
  }
  // Ignored output the run made is not in git, so removing the folder would lose it. Force does not override this.
  const kept = ignoredLeftBehind(repo, dest, dependencyLinks(dest));
  if (kept.length) return { content: `Worktree ${id} is kept. ${ignoredNote(kept)} The folder is at ${dest}; remove it by hand once those files are not needed.`, isError: true, recoverable: true };
  const gone = removeWorktree(repo, id);
  if (gone) void runWorktreeRemoveHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, id, path: dest }).catch(() => undefined);
  return gone
    ? { content: `Removed worktree ${id}.` }
    : { content: `Could not remove worktree ${id}.`, isError: true, recoverable: true };
}
