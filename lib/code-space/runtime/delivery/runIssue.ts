import { redactSecretText } from '@/lib/security/secrets';
import { parsePullRequestUrl } from '../pullRequests/github';
import { claimStart, updateLedger, type LedgerEntry } from './ledger';
import { issueRunPrompt, type StartDecision } from './intake';
import { proofSection, withProof, type CheckEvidence, type PictureSpot } from './proof';
import type { IssueSnapshot } from './trust';

/**
 * Starts a run (for an issue, or a fix or revert of main), follows it to its end, and opens its pull request: as a draft, or
 * after the person's yes. Every outside effect is injected in DeliveryDeps, so tests use a fake and the server uses the real
 * runtime, git and gh.
 */
export interface RunStatus {
  ended: boolean;
  /** done, failed, stopped, interrupted, ... as the run index has it. */
  state: string;
  note?: string;
  filesChanged?: number;
  needsLook?: boolean;
}

export interface PublishInput {
  copyPath: string;
  branch: string;
  title: string;
  body: string;
  draft: boolean;
}

export type CopyResult = { ok: true; path: string; branch: string; base: string } | { ok: false; why: string };

export interface DeliveryDeps {
  now: () => number;
  /** A run copy on its own branch, made from the fetched default branch. Fails with a reason when the fetch fails. */
  copy: (projectRoot: string, id: string) => Promise<CopyResult>;
  startAgent: (input: { projectRoot: string; projectName: string; prompt: string; sessionId: string; title: string }) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>;
  runStatus: (runId: string) => Promise<RunStatus | null>;
  evidence: (runId: string) => Promise<{ checks: CheckEvidence[]; screenshots: string[]; visibility: 'PUBLIC' | 'PRIVATE' | 'INTERNAL' }>;
  /** Commits what the copy holds, pushes its branch and opens the pull request. */
  publish: (input: PublishInput) => Promise<{ ok: true; url: string } | { ok: false; why: string }>;
  /** Pushes pictures to the codoptic-proof branch (never the change's branch), in a folder for the pull request. */
  pushPictures: (input: { copyPath: string; prNumber: number; screenshots: string[] }) => Promise<{ ok: true; urls: string[] } | { ok: false; why: string }>;
  /** Replaces the pull request's description. */
  editBody: (copyPath: string, prUrl: string, body: string) => Promise<{ ok: true } | { ok: false; why: string }>;
  /** Opens the watch on the new pull request, so comments and failing checks reach the same conversation. */
  watchPullRequest: (input: { url: string; copyPath: string; branch: string; title: string; projectName: string; sessionId: string; runId: string }) => Promise<void>;
  /** Tells the person one thing that needs them. */
  tell: (runId: string, text: string) => Promise<void>;
  changedFiles: (copyPath: string, baseSha: string) => Promise<string[]>;
}

export const RECORD_GRACE_MS = 2 * 60_000;

export const notChecked = (checks: CheckEvidence[], needsLook?: boolean): string[] => {
  const out: string[] = [];
  if (!checks.length) out.push('no check was recorded as run');
  if (needsLook) out.push('the run reported that some of its own checks did not all pass');
  return out;
};

/** The launch of any run: claim it in the ledger, copy, start the agent, record it. A restart after the claim finds the record. */
export interface RunSpec {
  key: string;
  issue: number;
  title: string;
  url: string;
  kind: 'issue' | 'repair';
  /** Built once the copy's branch is known. */
  prompt: (branch: string) => string;
  /** Repairs of main may come while an earlier run for the same issue is still going. */
  sameIssueCheck?: boolean;
  /** A person asked again for a repair that failed: its failed record is replaced. */
  retryFailed?: boolean;
  extra?: Partial<LedgerEntry>;
}

export async function launchRun(projectRoot: string, projectName: string, spec: RunSpec, deps: DeliveryDeps): Promise<LedgerEntry | null> {
  const claimed = await claimStart(
    projectRoot,
    { key: spec.key, issue: spec.issue, title: spec.title.slice(0, 300), url: spec.url, state: 'starting', kind: spec.kind, reason: 'Starting a run in its own copy.', startedAt: deps.now(), updatedAt: deps.now(), ...spec.extra },
    { sameIssueCheck: spec.sameIssueCheck, replaceFailed: spec.retryFailed },
  );
  if (!claimed.ok) return null;
  const set = (change: Partial<LedgerEntry>) => updateLedger(projectRoot, spec.key, (current) => ({ ...(current as LedgerEntry), ...change, updatedAt: deps.now() }));
  const copy = await deps.copy(projectRoot, `${spec.kind}-${spec.issue}-${deps.now().toString(36)}`);
  if (!copy.ok) return set({ state: 'failed', reason: copy.why.slice(0, 300) });
  const sessionId = `${spec.kind}-${spec.issue}-${deps.now()}`;
  const started = await deps.startAgent({ projectRoot: copy.path, projectName, prompt: spec.prompt(copy.branch), sessionId, title: spec.title.slice(0, 200) });
  if (!started.ok) return set({ state: 'failed', reason: started.error.slice(0, 300), copyPath: copy.path, branch: copy.branch, baseSha: copy.base });
  return set({ state: 'working', runId: started.runId, sessionId, copyPath: copy.path, branch: copy.branch, baseSha: copy.base, reason: 'Working on the change in its own copy.' });
}

/** Starts the run for a labelled issue. */
export function startIssueRun(input: { projectRoot: string; projectName: string; label: string; issue: IssueSnapshot; decision: Extract<StartDecision, { start: true }> }, deps: DeliveryDeps): Promise<LedgerEntry | null> {
  const { issue, decision } = input;
  return launchRun(
    input.projectRoot,
    input.projectName,
    { key: decision.key, issue: issue.number, title: `Issue #${issue.number}: ${issue.title}`, url: issue.url, kind: 'issue', prompt: (branch) => issueRunPrompt(issue, input.label, branch) },
    deps,
  );
}

/** The prompt of a fix or revert of main. Nothing is pushed, merged or deployed by the run. */
export function repairPrompt(input: { check: string; lastGood: string; firstBad: string; kind: 'fix' | 'revert' }): string {
  return [
    `Main is failing: the check "${input.check}" passed at ${input.lastGood} and fails now. It broke at ${input.firstBad}.`,
    input.kind === 'revert' ? "Prepare a revert of the commit that broke it, on this copy's branch, and run the checks." : "Prepare the smallest safe fix on this copy's branch, and run the checks.",
    'Do not push, do not merge, do not deploy. Say what you changed and what you checked.',
  ].join('\n\n');
}

/** Opens the pull request for a finished run. The description goes up first with pictures pending, then the pictures are pushed and the description is updated. */
export async function openIssuePullRequest(projectRoot: string, projectName: string, entry: LedgerEntry, draft: boolean, deps: DeliveryDeps, showOnPublic = false): Promise<LedgerEntry> {
  const set = (change: Partial<LedgerEntry>) => updateLedger(projectRoot, entry.key, (current) => ({ ...(current as LedgerEntry), ...change, updatedAt: deps.now() }));
  if (!entry.copyPath || !entry.branch || !entry.runId) return set({ state: 'failed', reason: 'The run copy is missing, so nothing can be opened.' });
  const evidence = await deps.evidence(entry.runId);
  const files = await deps.changedFiles(entry.copyPath, entry.baseSha ?? '');
  const closes = entry.kind === 'repair' ? `Repairs main: ${entry.brokenCheck ?? 'a failing check'} broke at ${entry.brokenFirstBad?.slice(0, 7) ?? 'a commit'}. Nothing is merged by Codoptic.` : `Closes #${entry.issue}`;
  const sectionFor = (pictures: PictureSpot) =>
    proofSection({ asked: entry.title, changed: files, checks: evidence.checks, notChecked: notChecked(evidence.checks), pictures });
  const body = withProof(closes, sectionFor(evidence.screenshots.length ? { kind: 'pending' } : { kind: 'none' }));
  const published = await deps.publish({ copyPath: entry.copyPath, branch: entry.branch, title: redactSecretText(entry.title).slice(0, 240), body: redactSecretText(body), draft });
  if (!published.ok) return set({ state: entry.state === 'ready' ? 'ready' : 'failed', reason: published.why.slice(0, 300) });
  const where = parsePullRequestUrl(published.url);
  await deps.watchPullRequest({ url: published.url, copyPath: entry.copyPath, branch: entry.branch, title: entry.title, projectName, sessionId: entry.sessionId ?? `issue-${entry.issue}`, runId: entry.runId });
  let pictureNote = '';
  if (evidence.screenshots.length && where) {
    let spot: PictureSpot;
    if (evidence.visibility === 'PUBLIC' && !showOnPublic) spot = { kind: 'withheld', count: evidence.screenshots.length };
    else {
      const pushed = await deps.pushPictures({ copyPath: entry.copyPath, prNumber: where.number, screenshots: evidence.screenshots });
      if (!pushed.ok) spot = { kind: 'failed', why: pushed.why };
      else spot = { kind: 'pushed', urls: pushed.urls };
    }
    const edited = await deps.editBody(entry.copyPath, published.url, redactSecretText(withProof(body, sectionFor(spot))));
    if (!edited.ok) pictureNote = ` The pictures could not be shown in the description: ${edited.why}`.slice(0, 300);
    else if (spot.kind === 'failed') pictureNote = ` The pictures could not be pushed: ${spot.why}`.slice(0, 300);
  }
  return set({
    state: 'pr_open',
    prUrl: published.url,
    prNumber: where?.number,
    reason: `${draft ? 'Open as a draft' : 'Open for review'}. Waiting for checks and review.${pictureNote}`,
  });
}

/**
 * Follows a run to its end and moves it on: to ready (waiting for a yes), to a draft pull request, or to failed. An interrupted
 * run is followed too: if its run finishes later (a resumed goal), it moves on as any other run does.
 */
export async function advanceIssueRun(projectRoot: string, projectName: string, entry: LedgerEntry, openAsDraft: boolean, deps: DeliveryDeps, showOnPublic = false): Promise<LedgerEntry> {
  const set = (change: Partial<LedgerEntry>) => updateLedger(projectRoot, entry.key, (current) => ({ ...(current as LedgerEntry), ...change, updatedAt: deps.now() }));
  if ((entry.state !== 'working' && entry.state !== 'interrupted') || !entry.runId) return entry;
  const status = await deps.runStatus(entry.runId);
  if (!status) {
    // A run's record appears a moment after it starts, so a missing one is only read as interrupted after a grace period.
    if (entry.state === 'interrupted' || deps.now() - entry.updatedAt < RECORD_GRACE_MS) return entry;
    return set({ state: 'interrupted', reason: 'The run stopped before it finished. Its conversation is saved; send a message to continue.' });
  }
  if (!status.ended) return entry.state === 'interrupted' ? set({ state: 'working', reason: 'The run is going again.' }) : entry;
  if (status.state !== 'done') return set({ state: status.state === 'interrupted' ? 'interrupted' : 'failed', reason: (status.note || `The run ended as ${status.state}.`).slice(0, 300) });
  if (!status.filesChanged) return set({ state: 'failed', reason: 'The run finished without changing any file, so there is no pull request to open.' });
  if (openAsDraft) return openIssuePullRequest(projectRoot, projectName, await set({ reason: 'Opening as a draft.' }), true, deps, showOnPublic);
  const ready = await set({ state: 'ready', reason: 'Ready. Say yes to open the pull request.' });
  await deps.tell(entry.runId, `${entry.kind === 'repair' ? 'The fix for main' : `Issue #${entry.issue}`} is ready for a pull request. Say yes in Needs you to open it for review, or open it as a draft.`);
  return ready;
}
