/**
 * Reads the checks on the main branch after a Codoptic pull request merged. Pure: the caller fetches the runs and the commit
 * list from `gh`. A check is "broken" only when it passed at some commit before and fails now, and it was not already failing
 * at the commit the merge was built on.
 */
export interface MainRun {
  runId: string;
  name: string;
  sha: string;
  /** success, failure, timed_out, cancelled, startup_failure, action_required, ... ('' while it runs). */
  conclusion: string;
  createdAt: number;
}

export type Finding =
  | { state: 'flaky'; check: string; sha: string; note: string }
  | { state: 'pre_existing'; check: string; since: string; note: string }
  | { state: 'broken'; check: string; lastGoodSha: string; firstBadSha: string; candidates: string[] }
  | { state: 'unknown'; check: string; note: string };

export const PASSING = new Set(['success', 'neutral', 'skipped']);
export const FAILING = new Set(['failure', 'timed_out', 'startup_failure', 'error']);
/** A cancelled run (a newer push cancels older ones) or one waiting for a person is no result: neither a pass nor a failure. */
export const NO_RESULT = new Set(['cancelled', 'action_required', 'stale']);

/** The checks that fail on the newest commit, read against the commits before it. `commits` is newest first. */
export function diagnoseMain(allRuns: readonly MainRun[], commits: readonly string[], parentSha?: string): Finding[] {
  if (!commits.length) return [];
  const runs = allRuns.filter((run) => !NO_RESULT.has(run.conclusion));
  const head = commits[0]!;
  const position = new Map(commits.map((sha, index) => [sha, index]));
  const names = [...new Set(runs.filter((run) => run.conclusion !== '').map((run) => run.name))];
  const findings: Finding[] = [];
  for (const check of names) {
    // The latest result for each commit, and whether a commit's results disagree (a re-run that changed its answer).
    const byCommit = new Map<string, { latest: string; latestAt: number; passed: boolean; failed: boolean }>();
    for (const run of runs.filter((item) => item.name === check && position.has(item.sha) && item.conclusion !== '')) {
      const seen = byCommit.get(run.sha) ?? { latest: '', latestAt: -1, passed: false, failed: false };
      if (run.createdAt >= seen.latestAt) Object.assign(seen, { latest: run.conclusion, latestAt: run.createdAt });
      seen.passed ||= PASSING.has(run.conclusion);
      seen.failed ||= FAILING.has(run.conclusion);
      byCommit.set(run.sha, seen);
    }
    const at = (sha: string) => byCommit.get(sha);
    const now = at(head);
    if (!now) continue;
    if (now.passed && now.failed) {
      findings.push({ state: 'flaky', check, sha: head, note: `"${check}" gave different results on the same commit. A re-run passed; nothing else is done.` });
      continue;
    }
    if (!FAILING.has(now.latest)) continue;
    // Already failing where the merge was built: not this merge's doing.
    const before = parentSha ? at(parentSha) : undefined;
    if (before && FAILING.has(before.latest)) {
      findings.push({ state: 'pre_existing', check, since: parentSha!, note: `"${check}" was already failing before this merge.` });
      continue;
    }
    // The nearest older commit where the check passed.
    const good = commits.findIndex((sha, index) => index > 0 && at(sha)?.passed === true && !at(sha)?.failed);
    if (good < 0) {
      findings.push({ state: 'unknown', check, note: `"${check}" fails now, and no earlier commit in the list passed it, so nothing can be blamed.` });
      continue;
    }
    // The oldest failing commit after the last pass is where it broke.
    let firstBad = good - 1;
    while (firstBad > 0 && !at(commits[firstBad]!)?.failed) firstBad -= 1;
    findings.push({ state: 'broken', check, lastGoodSha: commits[good]!, firstBadSha: commits[firstBad]!, candidates: commits.slice(0, good) });
  }
  return findings;
}

/**
 * A fix or a revert, whichever is smaller and safer. A revert when the breaking commit is this Codoptic merge and it touched
 * only a few files; otherwise a fix. Either way the change is prepared, never merged or deployed.
 */
export function chooseRepair(input: { culpritIsOurMerge: boolean; changedFiles: number }): 'revert' | 'fix' {
  return input.culpritIsOurMerge && input.changedFiles <= 5 ? 'revert' : 'fix';
}

export const WATCH_MS = 2 * 60 * 60_000;
