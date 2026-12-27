import { spawnSync } from 'node:child_process';
import { type ToolCall } from '@/lib/agent/providers';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { formatAutonomyBlockedToolMessage } from '../autonomyPolicy';
import { activeProjectRoots } from '../worktreeCleanup';
import { describeExcluded, planCommit } from '../commitSafety';
import { clipHeadTail } from '../outputClip';
import { abortMerge, continueMerge, mergeBranch, mergeStatus, mergeTouchedPaths, type ConflictFile, type MergeOutcome } from '../branchMerge';
import { asExternalData, failedRunLog, FAILING_CONCLUSIONS, parsePullRequestUrl, pullRequestUrlFrom, readSnapshot, replyToThread, runIdFromUrl, type PullRequestSnapshot } from '../pullRequests/github';
import { openPullRequestRecord } from '../pullRequests/watcher';
import { git, runValidationMatrix } from './readTools';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { str } from './shared';
import type { ToolHost } from './host';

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
  const named = namedFiles(call.input.files);
  if (named?.some((file) => file.startsWith('-'))) return { content: 'git_commit: a file name cannot start with "-".', isError: true };
  // Files the caller names are committed as given; otherwise secret-looking files are left out and named back.
  const plan = planCommit(ctx.root, named ? { explicit: named } : {});
  if (plan.error) return { content: `Could not read the changes: ${plan.error}`, isError: true, recoverable: true };
  const note = describeExcluded(plan.excluded);
  if (!plan.files.length) return { content: note || 'Nothing to commit: no file has changed.', isError: true, recoverable: true };
  const staged = await git(host, ['add', '-A', '--', ...plan.files], ctx, { requireRepo: true });
  if (staged.isError) return staged;
  // During a merge, git refuses a partial commit, so the merge is finished by committing what is staged.
  const merging = spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: ctx.root }).status === 0;
  const committed = await git(host, merging ? ['commit', '-m', message] : ['commit', '-m', message, '--only', '--', ...plan.files], ctx, { requireRepo: true });
  return note ? { ...committed, content: `${committed.content}\n${note}` } : committed;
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
  return git(host, ['push', '-u', 'origin', 'HEAD'], ctx, { allowRisky: true, requireRepo: true }).then(async (push) => {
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
  return formatMerge(outcome, branch);
}
