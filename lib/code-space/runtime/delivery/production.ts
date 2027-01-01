import { unnamedProvider } from '@/lib/health/unnamedProvider';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { clampAutonomy } from '../autonomyCeiling';
import { isValidationCommand } from '../completionEvidence';
import { getEventStore } from '../eventStore';
import { gh } from '../pullRequests/gh';
import { openPullRequestRecord } from '../pullRequests/watcher';
import { parsePullRequestUrl, pullRequestUrlFrom } from '../pullRequests/github';
import { getRunAbortSignal } from '../runAbortRegistry';
import { isPaused } from '../pauseSwitch';
import { hasEnded, readRunRecord } from '../runIndex';
import { AgentRuntimeRequestSchema } from '../run/schemas';
import { isMutatingTool } from '../toolBudget';
import { issueEvents, openIssuesWithLabel, permissionOf, visibilityOf, type Read } from './github';
import type { CheckEvidence } from './proof';
import type { CopyResult, DeliveryDeps, PublishInput } from './runIssue';
import type { PullState } from './watch';
import type { MainRun } from './watchMain';
import type { LoopDeps } from './loop';
import { listDeliveryProjects } from './projects';
import { alertPersonAbout } from './tell';
import { redactSecretText } from '@/lib/security/secrets';
import { commitCopy, copyFromDefault, defaultBranchOf } from './gitCopy';
import { READ_TIMEOUT_MS, runGit, WRITE_TIMEOUT_MS } from './gitRun';
import { pushPictureFiles } from './pictures';

/** The real effects: run copies, the agent runtime, git and gh. Only the server uses these; tests inject fakes or use local remotes. */

export const realCopy: DeliveryDeps['copy'] = async (projectRoot, id): Promise<CopyResult> => copyFromDefault(projectRoot, id);

export async function startRealAgent(input: { projectRoot: string; projectName: string; prompt: string; sessionId: string; title: string }): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
  const [{ AgentRuntime }, { trackRun, untrackRun }] = await Promise.all([import('../agentRuntime'), import('../runClients')]);
  const request = AgentRuntimeRequestSchema.parse({
    sessionId: input.sessionId,
    projectRoot: input.projectRoot,
    projectName: input.projectName,
    messages: [{ role: 'user', content: input.prompt }],
    model: '',
    providerId: unnamedProvider(),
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
        resolve({ ok: false, error: 'The run did not start.' });
      });
  });
}

export const realRunStatus: DeliveryDeps['runStatus'] = async (runId) => {
  const record = await readRunRecord(runId, (id) => getRunAbortSignal(id)?.aborted === false);
  if (!record) return null;
  return { ended: hasEnded(record.state), state: record.state, note: record.note, filesChanged: record.filesChanged, needsLook: record.needsLook };
};

/**
 * What the run's own recorded tool results say about each check, read in order. A command's latest result is what counts. A
 * result that came before the last change to a file is "ran before the last change", never a pass. Failure is the writer's
 * own signal: a validation command's failure is recorded as tool.completed with `error` set (codeAgentLoop.ts, the emitRuntime
 * call after the tool result), so a failed run is shown as failed.
 */
/** Programs that only print or look. Anything else may change files, so it is treated as a change. */
const READ_PROGRAMS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'file', 'stat', 'which', 'type', 'pwd', 'echo', 'printf', 'true', 'false', 'cd', 'diff', 'du', 'df', 'tree', 'realpath', 'basename', 'dirname', 'printenv', 'uname', 'date', 'whoami', 'sort', 'uniq', 'cut', 'tr', 'jq', 'less', 'more', 'readlink', 'nl', 'test', '[']);
const READ_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'remote', 'blame']);
const SAFE_REDIRECT = /\b(?:[12]?>&[12]|&?>\s*\/dev\/null|[12]>\s*\/dev\/null)/g;

/**
 * Whether a shell command may have changed files. A command is a read when every part of it (joined by &&, ||, ; or a pipe)
 * is a read-only program, a validation command, or a git read; any redirect into a file, in-place sed, delete or unknown
 * program counts as a change. When in doubt it is a change, so a check run before it is never shown as passed.
 */
export function commandMayChangeFiles(command: string): boolean {
  const withoutSafeRedirects = command.replace(SAFE_REDIRECT, ' ');
  if (/(^|[^<])>/.test(withoutSafeRedirects)) return true;
  for (const part of withoutSafeRedirects.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/).filter((word) => word && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
    if (!words.length) continue;
    const program = words[0]!.replace(/^.*\//, '');
    const rest = words.slice(1).join(' ');
    if (/\s(--fix|--write|--update|--update-snapshot|-u|--in-place)(\s|=|$)/.test(` ${part.trim()}`)) return true; // a check that rewrites files
    if (isValidationCommand(part.trim())) continue;
    if (program === 'git') {
      if (READ_GIT.has(words[1] ?? '') || (words[1] === 'branch' && /^(--show-current|--list|-a|-v)?$/.test(rest))) continue;
      return true;
    }
    if (program === 'sed') {
      if (/(^|\s)-[a-zA-Z]*i|--in-place|(^|\s)w\s/.test(rest)) return true;
      continue;
    }
    if (program === 'find') {
      if (/-delete|-exec|-ok|-fprint/.test(rest)) return true;
      continue;
    }
    if (READ_PROGRAMS.has(program)) continue;
    return true;
  }
  return false;
}

export function checksFromEvents(events: ReadonlyArray<{ type: string; payload?: unknown }>): CheckEvidence[] {
  let lastChange = -1;
  const latest = new Map<string, { index: number; failed: boolean }>();
  events.forEach((event, index) => {
    if (event.type !== 'tool.completed' && event.type !== 'tool.failed') return;
    const payload = (event.payload ?? {}) as { tool?: unknown; command?: unknown; error?: unknown };
    if (payload.tool === 'run_command') {
      // A shell command: a change unless it is a read. No recorded list of changed files exists yet, so it is not trusted.
      if (typeof payload.command !== 'string' || commandMayChangeFiles(payload.command)) lastChange = index;
    } else if (typeof payload.tool === 'string' && isMutatingTool(payload.tool)) lastChange = index;
    if (typeof payload.command !== 'string' || !isValidationCommand(payload.command)) return;
    latest.set(payload.command, { index, failed: event.type === 'tool.failed' || payload.error !== undefined });
  });
  return [...latest.entries()].map(([command, last]) => ({
    command,
    // A check that also changed files (eslint --fix) is before its own change: equal indexes count as before.
    result: last.failed ? 'failed' : last.index <= lastChange ? 'ran_before_last_change' : 'passed',
  }));
}

/** Pictures the run took: the browser screenshots saved under the run's own folder. */
async function screenshotsOf(projectRoot: string, runId: string): Promise<string[]> {
  const dir = projectStatePath(projectRoot, 'runs', runId.replace(/[^a-zA-Z0-9_.-]+/g, '-'), 'browser');
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.filter((name) => /\.png$/i.test(name)).sort().slice(0, 10).map((name) => path.join(dir, name));
}

export const realEvidence: DeliveryDeps['evidence'] = async (runId) => {
  const events = await getEventStore().list(runId);
  const record = await readRunRecord(runId, () => false);
  const folder = record?.projectRoot ?? '';
  const visibility = folder ? await visibilityOf(folder) : { ok: true as const, value: 'PUBLIC' as const };
  return {
    checks: checksFromEvents(events),
    screenshots: folder ? await screenshotsOf(folder, runId) : [],
    visibility: visibility.ok ? visibility.value : 'PUBLIC',
  };
};

export const realPublish: DeliveryDeps['publish'] = async (input: PublishInput) => {
  // Redacted again here, at the edge where GitHub is told: nothing secret goes to gh whatever the caller passed.
  const title = redactSecretText(input.title).slice(0, 240);
  const body = redactSecretText(input.body);
  const committed = await commitCopy(input.copyPath, input.title);
  if (committed.problem) return { ok: false, why: committed.problem.slice(0, 300) };
  const pushed = await runGit(input.copyPath, ['push', '-u', 'origin', input.branch], { timeoutMs: WRITE_TIMEOUT_MS });
  if (pushed.error) return { ok: false, why: pushed.error.slice(0, 300) };
  if (pushed.status !== 0) return { ok: false, why: `The branch could not be pushed: ${(pushed.stderr || '').split('\n')[0]}`.slice(0, 300) };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-pr-'));
  const bodyFile = path.join(dir, `${randomUUID()}.md`);
  try {
    await fs.writeFile(bodyFile, body, { mode: 0o600 });
    const made = await gh(['pr', 'create', ...(input.draft ? ['--draft'] : []), '--head', input.branch, '--title', title, '--body-file', bodyFile], input.copyPath);
    if (!made.ok) return { ok: false, why: made.message };
    const url = pullRequestUrlFrom(made.stdout);
    return url ? { ok: true, url } : { ok: false, why: 'gh did not print the pull request address.' };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

export const realPushPictures: DeliveryDeps['pushPictures'] = async ({ copyPath, prNumber, screenshots }) => {
  const viewed = await gh(['pr', 'view', String(prNumber), '--json', 'url'], copyPath);
  if (!viewed.ok) return { ok: false, why: viewed.message };
  const where = parsePullRequestUrl(JSON.parse(viewed.stdout).url as string);
  if (!where) return { ok: false, why: 'the pull request address is not known' };
  return pushPictureFiles({ copyPath, prNumber, owner: where.owner, repo: where.repo, screenshots });
};

export const realEditBody: DeliveryDeps['editBody'] = async (copyPath, prUrl, body) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-pr-'));
  const bodyFile = path.join(dir, `${randomUUID()}.md`);
  try {
    await fs.writeFile(bodyFile, redactSecretText(body), { mode: 0o600 });
    const edited = await gh(['pr', 'edit', prUrl, '--body-file', bodyFile], copyPath);
    return edited.ok ? { ok: true } : { ok: false, why: edited.message };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

export const realChangedFiles = async (copyPath: string, base: string): Promise<string[]> => {
  if (!base) return [];
  const diff = await runGit(copyPath, ['diff', '--name-only', base, 'HEAD'], { timeoutMs: READ_TIMEOUT_MS });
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
  if (state !== 'MERGED' || !mergedSha) return { ok: true, value: { state } };
  const commit = await gh(['api', `repos/${where.owner}/${where.repo}/commits/${mergedSha}`, '--jq', '.parents[0].sha'], projectRoot);
  return { ok: true, value: { state, mergedSha, parentSha: commit.ok ? commit.stdout.trim() || undefined : undefined } };
};

/** The runs and commits on the repository's default branch (read from the remote, not assumed to be main). */
export const realMainView = async (projectRoot: string): Promise<{ ok: true; runs: MainRun[]; commits: string[] } | { ok: false; why: string }> => {
  const named = await defaultBranchOf(projectRoot);
  if (!named.ok) return named;
  const runsRaw = await gh(['run', 'list', '--branch', named.branch, '--limit', '100', '--json', 'databaseId,headSha,conclusion,status,name,createdAt'], projectRoot);
  if (!runsRaw.ok) return { ok: false, why: runsRaw.message };
  const commitsRaw = await gh(['api', `repos/:owner/:repo/commits?sha=${encodeURIComponent(named.branch)}&per_page=50`, '--jq', '.[].sha'], projectRoot);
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
    pushPictures: realPushPictures,
    editBody: realEditBody,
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

