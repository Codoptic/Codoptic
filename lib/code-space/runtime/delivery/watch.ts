import { claimStart, updateLedger, type LedgerEntry } from './ledger';
import { diagnoseMain, chooseRepair, FAILING, WATCH_MS, type MainRun } from './watchMain';
import { launchRun, repairPrompt, type DeliveryDeps } from './runIssue';

/**
 * Follows a Codoptic pull request to its merge, then watches main for a while. Nothing here merges, reverts or deploys.
 * A break is recorded once per check and first bad commit, and that record is on disk, so a restart does not repeat it.
 * A break from this Codoptic merge starts a fix or revert by itself. A break from anyone else's commit waits for the person.
 */
export interface PullState {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  mergedSha?: string;
  parentSha?: string;
}

export interface MainDeps extends DeliveryDeps {
  pullState: (projectRoot: string, url: string) => Promise<{ ok: true; value: PullState } | { ok: false; why: string }>;
  mainView: (projectRoot: string) => Promise<{ ok: true; runs: MainRun[]; commits: string[] } | { ok: false; why: string }>;
  filesIn: (projectRoot: string, sha: string) => Promise<number>;
}

const set = (projectRoot: string, key: string, deps: Pick<MainDeps, 'now'>, change: Partial<LedgerEntry>) =>
  updateLedger(projectRoot, key, (current) => ({ ...(current as LedgerEntry), ...change, updatedAt: deps.now() }));

/** The record of one break's fix (a repair run) and the record of one break that waits for the person. */
export const repairKeyOf = (check: string, firstBad: string): string => `repair#${check}@${firstBad}`;
export const breakKeyOf = (check: string, firstBad: string): string => `break#${check}@${firstBad}`;

/** One look at a pull request in pr_open: merged, closed, or still open. */
export async function lookAtPullRequest(projectRoot: string, entry: LedgerEntry, deps: MainDeps, watchMain: boolean): Promise<LedgerEntry> {
  if (entry.state !== 'pr_open' || !entry.prUrl) return entry;
  const pulled = await deps.pullState(projectRoot, entry.prUrl);
  if (!pulled.ok) return entry;
  if (pulled.value.state === 'CLOSED') return set(projectRoot, entry.key, deps, { state: 'closed', reason: 'Closed without merging.' });
  if (pulled.value.state !== 'MERGED') return entry;
  const watchUntil = watchMain ? deps.now() + WATCH_MS : undefined;
  return set(projectRoot, entry.key, deps, {
    state: 'merged',
    mergedSha: pulled.value.mergedSha,
    parentSha: pulled.value.parentSha,
    watchUntil,
    reason: watchMain ? 'Merged. Watching the checks on main for a while.' : 'Merged. Main is not watched (switched off).',
  });
}

/** Starts the fix or revert for a break, once: the record is claimed before the copy is made. Null when it already exists. */
export function startRepair(projectRoot: string, projectName: string, input: { check: string; lastGood: string; firstBad: string; issue: number; url: string; kind: 'fix' | 'revert'; culpritOurs: boolean; retryFailed?: boolean }, deps: DeliveryDeps) {
  return launchRun(
    projectRoot,
    projectName,
    {
      key: repairKeyOf(input.check, input.firstBad),
      issue: input.issue,
      title: `Repair main: ${input.check}`,
      url: input.url,
      kind: 'repair',
      sameIssueCheck: false,
      retryFailed: input.retryFailed,
      extra: { brokenCheck: input.check, brokenLastGood: input.lastGood, brokenFirstBad: input.firstBad, culpritOurs: input.culpritOurs },
      prompt: () => repairPrompt({ check: input.check, lastGood: input.lastGood, firstBad: input.firstBad, kind: input.kind }),
    },
    deps,
  );
}

/**
 * A break closes once its check passes again on a later commit of the default branch: the newest commit that ran the check
 * after the break must have a passing run and no failing one. The ledger records the close.
 */
export async function closeBreakIfFixed(projectRoot: string, entry: LedgerEntry, deps: MainDeps): Promise<LedgerEntry> {
  if (entry.kind !== 'break' || entry.state !== 'broken' || !entry.brokenCheck || !entry.brokenFirstBad) return entry;
  const view = await deps.mainView(projectRoot);
  if (!view.ok) return entry;
  const badAt = view.commits.indexOf(entry.brokenFirstBad);
  if (badAt <= 0) return entry;
  const check = entry.brokenCheck;
  const newer = view.commits.slice(0, badAt);
  const at = newer.find((sha) => view.runs.some((run) => run.name === check && run.sha === sha && (run.conclusion === 'success' || FAILING.has(run.conclusion))));
  if (!at) return entry;
  const atSha = view.runs.filter((run) => run.name === check && run.sha === at);
  if (atSha.some((run) => FAILING.has(run.conclusion)) || !atSha.some((run) => run.conclusion === 'success')) return entry;
  return set(projectRoot, entry.key, deps, { state: 'closed', reason: `"${check}" passes again on ${at.slice(0, 7)}, so this break is closed.` });
}

/** One look at main for a merged entry: healthy once the watch ends clean, or a break recorded once and acted on as it is owned. */
export async function watchMainOnce(projectRoot: string, projectName: string, entry: LedgerEntry, deps: MainDeps): Promise<LedgerEntry> {
  if (entry.state !== 'merged' || entry.watchUntil === undefined) return entry;
  const now = deps.now();
  const view = await deps.mainView(projectRoot);
  if (!view.ok) return entry;
  const findings = diagnoseMain(view.runs, view.commits, entry.parentSha);
  const broken = findings.find((finding) => finding.state === 'broken');
  if (broken && broken.state === 'broken') {
    // Ours only when this merge is the sole candidate. With several commits in the window, nothing is blamed on this merge.
    const count = broken.candidates.length;
    const culpritOurs = Boolean(entry.mergedSha && count === 1 && broken.candidates[0] === entry.mergedSha);
    const ourMergeAmong = Boolean(entry.mergedSha && broken.candidates.includes(entry.mergedSha));
    const base = { check: broken.check, lastGood: broken.lastGoodSha, firstBad: broken.firstBadSha, issue: entry.issue, url: entry.url, culpritOurs };
    const where = broken.firstBadSha.slice(0, 7);
    const several = `It could be one of ${count} commits, and this merge is one of them.`;
    if (culpritOurs && entry.mergedSha) {
      const kind = chooseRepair({ culpritIsOurMerge: true, changedFiles: await deps.filesIn(projectRoot, entry.mergedSha) });
      const started = await startRepair(projectRoot, projectName, { ...base, kind }, deps);
      if (started && entry.runId) await deps.tell(entry.runId, `Main broke: "${broken.check}" fails since ${where}, from this merge. Codoptic started a ${kind} in its own copy. Nothing is merged or deployed.`);
    } else {
      // Someone else's commit: nothing starts. The person is told once and may start a fix from the page.
      const claimed = await claimStart(
        projectRoot,
        {
          key: breakKeyOf(broken.check, broken.firstBadSha),
          issue: entry.issue,
          title: `Main broke: ${broken.check}`,
          url: entry.url,
          state: 'broken',
          kind: 'break',
          reason: ourMergeAmong
            ? `"${broken.check}" fails since ${where}. ${several} Nothing has started; start a fix when you are ready.`
            : `"${broken.check}" fails since ${where}, not from this merge. Nothing has started; start a fix when you are ready.`,
          brokenCheck: broken.check,
          brokenLastGood: broken.lastGoodSha,
          brokenFirstBad: broken.firstBadSha,
          culpritOurs: false,
          ...(entry.runId ? { runId: entry.runId } : {}),
          startedAt: now,
          updatedAt: now,
        },
        { sameIssueCheck: false },
      );
      if (claimed.ok && entry.runId) {
        await deps.tell(
          entry.runId,
          ourMergeAmong
            ? `Main broke: "${broken.check}" fails since ${where}. ${several} Nothing has started. Start a fix from the Issues page when you are ready; a revert is not offered.`
            : `Main broke: "${broken.check}" fails since ${where}, from a commit that is not this merge. Nothing has started. Start a fix from the Issues page when you are ready.`,
        );
      }
    }
    return entry;
  }
  // Not this merge's doing, or a re-run that passed: noted on the item, and the watch goes on.
  const noted = findings.find((finding) => finding.state === 'flaky' || finding.state === 'pre_existing')?.note.slice(0, 300);
  if (entry.watchUntil !== undefined && now >= entry.watchUntil) return set(projectRoot, entry.key, deps, { state: 'healthy', reason: noted ?? 'Main has stayed healthy for the whole watch.' });
  return noted && noted !== entry.reason ? set(projectRoot, entry.key, deps, { reason: noted }) : entry;
}
