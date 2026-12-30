import { updateLedger, type LedgerEntry } from './ledger';
import { diagnoseMain, chooseRepair, WATCH_MS, type MainRun } from './watchMain';
import type { DeliveryDeps } from './runIssue';

/**
 * Follows a Codoptic pull request to its merge, then watches main for a while. Nothing here merges, reverts or deploys.
 * A broken main starts a fix or a revert in its own copy and puts one item in Needs you with the reason.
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

/** One look at main for a merged entry: healthy once the watch ends clean, or a fix or revert and one item for the person when it broke. */
export async function watchMainOnce(projectRoot: string, projectName: string, entry: LedgerEntry, deps: MainDeps): Promise<LedgerEntry> {
  if (entry.state !== 'merged' && entry.state !== 'broken') return entry;
  const now = deps.now();
  if (entry.watchUntil === undefined && entry.state === 'merged') return entry;
  const view = await deps.mainView(projectRoot);
  if (!view.ok) return entry;
  const findings = diagnoseMain(view.runs, view.commits, entry.parentSha);
  const broken = findings.find((finding) => finding.state === 'broken');
  const head = view.commits[0];
  if (broken && broken.state === 'broken') {
    if (entry.alertedSha === head) return entry;
    const ours = Boolean(entry.mergedSha && broken.candidates.includes(entry.mergedSha));
    const files = ours && entry.mergedSha ? await deps.filesIn(projectRoot, entry.mergedSha) : 0;
    const kind = chooseRepair({ culpritIsOurMerge: ours, changedFiles: files });
    const copy = deps.copy(projectRoot, entry.issue);
    let repairRunId: string | undefined;
    if (copy.ok) {
      const prompt = [
        `Main is failing: the check "${broken.check}" passed at ${broken.lastGoodSha} and fails now. It broke at ${broken.firstBadSha}.`,
        kind === 'revert' ? 'Prepare a revert of the commit that broke it, on this copy\'s branch, and run the checks.' : 'Prepare the smallest safe fix on this copy\'s branch, and run the checks.',
        'Do not push, do not merge, do not deploy. Say what you changed and what you checked.',
      ].join('\n\n');
      const started = await deps.startAgent({ projectRoot: copy.path, projectName, prompt, sessionId: `repair-${entry.issue}-${now}`, title: `Repair main: ${broken.check}`.slice(0, 200) });
      if (started.ok) repairRunId = started.runId;
    }
    const reason = `Main broke: "${broken.check}" fails since ${broken.firstBadSha.slice(0, 7)}. Codoptic prepared a ${kind} in its own copy${repairRunId ? '' : ' (the copy could not start)'}. Nothing is merged or deployed.`;
    if (entry.runId) await deps.tell(entry.runId, reason);
    return set(projectRoot, entry.key, deps, { state: 'broken', reason, alertedSha: head, repairRunId });
  }
  // Not this merge's doing, or a re-run that passed: noted on the item, and the watch goes on.
  const noted = findings.find((finding) => finding.state === 'flaky' || finding.state === 'pre_existing')?.note.slice(0, 300);
  if (entry.state === 'broken') return set(projectRoot, entry.key, deps, { state: 'merged', reason: 'Main is passing again.' });
  if (entry.watchUntil !== undefined && now >= entry.watchUntil) return set(projectRoot, entry.key, deps, { state: 'healthy', reason: noted ?? 'Main has stayed healthy for the whole watch.' });
  return noted && noted !== entry.reason ? set(projectRoot, entry.key, deps, { reason: noted }) : entry;
}
