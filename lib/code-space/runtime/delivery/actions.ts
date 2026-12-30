import { readDeliveryFile } from './settings';
import { listLedger, type LedgerEntry } from './ledger';
import { openIssuePullRequest } from './runIssue';
import { realLoopDeps } from './production';

/**
 * The person said yes (or chose draft). Opens the pull request of a run that is ready. Refused for anything else, so a
 * click cannot open a pull request from an unfinished run.
 */
export async function approveOpen(projectRoot: string, key: string, mode: 'review' | 'draft'): Promise<{ ok: true; entry: LedgerEntry } | { ok: false; status: 404 | 409; error: string }> {
  const file = await readDeliveryFile(projectRoot);
  if (!file) return { ok: false, status: 404, error: 'Start work from issues is not set up for this project.' };
  const entry = (await listLedger(projectRoot)).find((item) => item.key === key);
  if (!entry) return { ok: false, status: 404, error: 'That issue is not in the list. It may have been cleared.' };
  if (entry.state !== 'ready') return { ok: false, status: 409, error: 'That pull request is not ready to open.' };
  const deps = realLoopDeps();
  const opened = await openIssuePullRequest(projectRoot, file.projectName, entry, mode === 'draft', deps);
  return { ok: true, entry: opened };
}
