import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { HARDENED_GIT_ENV, hardenGitArgs } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { clampAutonomy } from '../autonomyCeiling';
import { isValidationCommand } from '../completionEvidence';
import { getEventStore } from '../eventStore';
import { gh } from '../pullRequests/gh';
import { openPullRequestRecord } from '../pullRequests/watcher';
import { parsePullRequestUrl, pullRequestUrlFrom } from '../pullRequests/github';
import { makeRunCopy, keepRunCopy } from '../runCopies';
import { getRunAbortSignal } from '../runAbortRegistry';
import { isPaused } from '../pauseSwitch';
import { folderOfRun, hasEnded, readRunRecord } from '../runIndex';
import { AgentRuntimeRequestSchema } from '../run/schemas';
import { commitWorktree } from '../worktreeManager';
import { openIssuesWithLabel, issueEvents, permissionOf, visibilityOf, type Read } from './github';
import type { CheckEvidence } from './proof';
import type { DeliveryDeps, PublishInput } from './runIssue';
import type { PullState } from './watch';
import type { MainRun } from './watchMain';
import type { LoopDeps } from './loop';
import { listDeliveryProjects } from './projects';
import { alertPersonAbout } from './tell';

/** The real effects: run copies, the agent runtime, git and gh. Everything here runs only from the server, never from tests. */
const ok = <T,>(value: T) => ({ ok: true as const, value });

function git(cwd: string, args: string[]) {
  return spawnSync('git', hardenGitArgs(['-C', cwd, ...args]), { encoding: 'utf8', env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV) });
}

export const realCopy: DeliveryDeps['copy'] = (projectRoot, issueNumber) => {
  const made = makeRunCopy(projectRoot);
  if (!made.ok) return { ok: false, why: made.why };
  const base = git(made.copy.path, ['rev-parse', 'HEAD']).stdout.trim();
  if (!base) return { ok: false, why: 'The copy has no commit to start from.' };
  keepRunCopy(made.copy, `Issue #${issueNumber}`);
  return { ok: true, path: made.copy.path, branch: made.copy.branch, base };
};

export async function startRealAgent(input: { projectRoot: string; projectName: string; prompt: string; sessionId: string; title: string }): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
  const [{ AgentRuntime }, { trackRun, untrackRun }] = await Promise.all([import('../agentRuntime'), import('../runClients')]);
  const request = AgentRuntimeRequestSchema.parse({
    sessionId: input.sessionId,
    projectRoot: input.projectRoot,
    projectName: input.projectName,
    messages: [{ role: 'user', content: input.prompt }],
    model: '',
    providerId: 'freerouter',
    apiKey: '',
    mode: 'code',
    autonomy: clampAutonomy('auto_safe_tools').value,
    unattended: true,
  });
  return new Promise((resolve) => {
    let runId: string | undefined;
    const emit = (event: AgentSSEEvent) => {
      if (!runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
        runId = event.event.runId;
        trackRun(runId, { projectName: input.projectName, headless: false });
        resolve({ ok: true, runId });
      }
    };
    new AgentRuntime()
      .run(request, emit)
      .catch((error: unknown) => resolve({ ok: false, error: error instanceof Error ? error.message : 'The run stopped with an error.' }))
      .finally(() => {
        if (runId) untrackRun(runId);
        if (!runId) resolve({ ok: false, error: 'The run did not start.' });
      });
  });
}

export const realRunStatus: DeliveryDeps['runStatus'] = async (runId) => {
  const record = await readRunRecord(runId, (id) => getRunAbortSignal(id)?.aborted === false);
  if (!record) return null;
  return { ended: hasEnded(record.state), state: record.state, note: record.note, filesChanged: record.filesChanged, needsLook: record.needsLook };
};

export const realEvidence: DeliveryDeps['evidence'] = async (runId) => {
  const events = await getEventStore().list(runId);
  const checks = new Map<string, CheckEvidence>();
  for (const event of events) {
    const payload = event.payload as { command?: unknown } | undefined;
    if ((event.type !== 'tool.completed' && event.type !== 'tool.failed') || typeof payload?.command !== 'string') continue;
    if (!isValidationCommand(payload.command)) continue;
    // Each command keeps its latest result; a failure is never hidden by a later pass of a different command.
    checks.set(payload.command, { command: payload.command, exitCode: event.type === 'tool.completed' ? 0 : 1 });
  }
  const record = await readRunRecord(runId, () => false);
  const visibility = record ? await visibilityOf(folderOfRun(record)) : { ok: true as const, value: 'PUBLIC' as const };
  return { checks: [...checks.values()], screenshots: [], visibility: visibility.ok ? visibility.value : 'PUBLIC' };
};

export const realPublish: DeliveryDeps['publish'] = async (input: PublishInput) => {
  const committed = commitWorktree(input.copyPath, input.title);
  if (committed.problem) return { ok: false, why: committed.problem.slice(0, 300) };
  const pushed = git(input.copyPath, ['push', '-u', 'origin', input.branch]);
  if (pushed.status !== 0) return { ok: false, why: `The branch could not be pushed: ${(pushed.stderr || '').split('\n')[0]}`.slice(0, 300) };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-pr-'));
  const bodyFile = path.join(dir, `${randomUUID()}.md`);
  try {
    await writeFile(bodyFile, input.body, { mode: 0o600 });
    const made = await gh(['pr', 'create', ...(input.draft ? ['--draft'] : []), '--head', input.branch, '--title', input.title, '--body-file', bodyFile], input.copyPath);
    if (!made.ok) return { ok: false, why: made.message };
    const url = pullRequestUrlFrom(made.stdout);
    return url ? { ok: true, url } : { ok: false, why: 'gh did not print the pull request address.' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

export const realChangedFiles = async (copyPath: string, base: string): Promise<string[]> => {
  if (!base) return [];
  const diff = git(copyPath, ['diff', '--name-only', base, 'HEAD']);
  return diff.status === 0 ? diff.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
};

export const realPullState = async (projectRoot: string, url: string): Promise<{ ok: true; value: PullState } | { ok: false; why: string }> => {
  const where = parsePullRequestUrl(url);
  if (!where) return { ok: false, why: 'not a pull request address' };
  const viewed = await gh(['pr', 'view', url, '--json', 'state,mergeCommit'], projectRoot);
  if (!viewed.ok) return { ok: false, why: viewed.message };
  const data = JSON.parse(viewed.stdout) as { state?: string; mergeCommit?: { oid?: string } | null };
  const state = (data.state ?? 'OPEN').toUpperCase() as PullState['state'];
  const mergedSha = data.mergeCommit?.oid ?? undefined;
  if (state !== 'MERGED' || !mergedSha) return ok({ state });
  const commit = await gh(['api', `repos/${where.owner}/${where.repo}/commits/${mergedSha}`, '--jq', '.parents[0].sha'], projectRoot);
  return ok({ state, mergedSha, parentSha: commit.ok ? commit.stdout.trim() || undefined : undefined });
};

export const realMainView = async (projectRoot: string): Promise<{ ok: true; runs: MainRun[]; commits: string[] } | { ok: false; why: string }> => {
  const runsRaw = await gh(['run', 'list', '--branch', 'main', '--limit', '100', '--json', 'databaseId,headSha,conclusion,status,name,createdAt'], projectRoot);
  if (!runsRaw.ok) return { ok: false, why: runsRaw.message };
  const commitsRaw = await gh(['api', 'repos/:owner/:repo/commits?sha=main&per_page=50', '--jq', '.[].sha'], projectRoot);
  if (!commitsRaw.ok) return { ok: false, why: commitsRaw.message };
  const items = JSON.parse(runsRaw.stdout) as Array<{ databaseId: number; headSha: string; conclusion: string; status: string; name: string; createdAt: string }>;
  const runs: MainRun[] = items.map((item) => ({ runId: String(item.databaseId), name: item.name, sha: item.headSha, conclusion: item.status === 'completed' ? item.conclusion.toLowerCase() : '', createdAt: Date.parse(item.createdAt) || 0 }));
  return { ok: true, runs, commits: commitsRaw.stdout.split('\n').map((line) => line.trim()).filter(Boolean) };
};

export const realFilesIn = async (projectRoot: string, sha: string): Promise<number> => {
  const files = await gh(['api', `repos/:owner/:repo/commits/${sha}`, '--jq', '.files | length'], projectRoot);
  return files.ok ? Number(files.stdout.trim()) || 0 : 0;
};

/** The real loop dependencies, as the server starts them. */
export function realLoopDeps(): LoopDeps {
  const deps: DeliveryDeps = {
    now: () => Date.now(),
    copy: realCopy,
    startAgent: startRealAgent,
    runStatus: realRunStatus,
    evidence: realEvidence,
    publish: realPublish,
    watchPullRequest: async ({ url, copyPath, branch, title, projectName, sessionId, runId }) => {
      const where = parsePullRequestUrl(url);
      if (!where) return;
      await openPullRequestRecord({ url, owner: where.owner, repo: where.repo, number: where.number, title, branch, projectRoot: copyPath, projectName, sessionId, runId });
    },
    tell: alertPersonAbout,
    changedFiles: realChangedFiles,
  };
  return {
    ...deps,
    pullState: realPullState,
    mainView: realMainView,
    filesIn: realFilesIn,
    listProjects: listDeliveryProjects,
    issuesWithLabel: (root: string, label: string): Promise<Read<import('./trust').IssueSnapshot[]>> => openIssuesWithLabel(root, label),
    eventsOf: (root: string, issue: number) => issueEvents(root, issue),
    permissionOf: (root: string, login: string) => permissionOf(root, login),
    paused: () => isPaused(),
  } as LoopDeps;
}

