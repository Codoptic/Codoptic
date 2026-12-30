import { readDeliveryFile } from './settings';
import { listLedger, updateLedger, type LedgerEntry } from './ledger';
import { openIssuePullRequest } from './runIssue';
import { startRepair, breakKeyOf, repairKeyOf } from './watch';
import { realLoopDeps } from './production';

/**
 * The person's yes or button on the page. Each one checks the state first, so a click cannot open a pull request from an
 * unfinished run, or start a fix twice.
 */
type Outcome<T> = { ok: true; value: T } | { ok: false; status: 404 | 409; error: string };

/** Opens the pull request of a ready run (an issue or a repair), as a review or a draft. */
export async function approveOpen(projectRoot: string, key: string, mode: 'review' | 'draft'): Promise<Outcome<LedgerEntry>> {
  const file = await readDeliveryFile(projectRoot);
  if (!file) return { ok: false, status: 404, error: 'Start work from issues is not set up for this project.' };
  const entry = (await listLedger(projectRoot)).find((item) => item.key === key);
  if (!entry) return { ok: false, status: 404, error: 'That item is not in the list. It may have been cleared.' };
  if (entry.state !== 'ready') return { ok: false, status: 409, error: 'That pull request is not ready to open.' };
  const opened = await openIssuePullRequest(projectRoot, file.projectName, entry, mode === 'draft', realLoopDeps(), file.settings.showScreenshotsOnPublic);
  return { ok: true, value: opened };
}

/** The person chose to fix a break that someone else's commit caused. Starts one fix; a second press is refused. */
export async function startFixForBreak(projectRoot: string, key: string): Promise<Outcome<{ runKey: string }>> {
  const file = await readDeliveryFile(projectRoot);
  if (!file) return { ok: false, status: 404, error: 'Start work from issues is not set up for this project.' };
  // A break waiting for the person, or a repair that failed and may be tried again.
  const brk = (await listLedger(projectRoot)).find((item) => item.key === key && (item.kind === 'break' || (item.kind === 'repair' && item.state === 'failed')));
  if (!brk || !brk.brokenCheck || !brk.brokenFirstBad || !brk.brokenLastGood) return { ok: false, status: 404, error: 'That break is not in the list.' };
  const expected = brk.kind === 'break' ? breakKeyOf(brk.brokenCheck, brk.brokenFirstBad) : repairKeyOf(brk.brokenCheck, brk.brokenFirstBad);
  if (brk.key !== expected) return { ok: false, status: 409, error: 'That break record does not match its commit.' };
  const started = await startRepair(
    projectRoot,
    file.projectName,
    { check: brk.brokenCheck, lastGood: brk.brokenLastGood, firstBad: brk.brokenFirstBad, issue: brk.issue, url: brk.url, kind: 'fix', culpritOurs: brk.culpritOurs === true, retryFailed: true },
    realLoopDeps(),
  );
  if (!started) return { ok: false, status: 409, error: 'A fix for this break has already started.' };
  // The break keeps its place until main passes; its line says a fix is being made, and it is no longer asked for again.
  if (brk.kind === 'break') {
    await updateLedger(projectRoot, brk.key, (current) => ({ ...(current as LedgerEntry), fixKey: started.key, reason: 'A fix is being made in its own copy. Its line below shows the progress.', updatedAt: Date.now() }));
  }
  return { ok: true, value: { runKey: started.key } };
}
