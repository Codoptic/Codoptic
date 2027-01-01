import { addToQueue, readQueue } from './mergeQueue';
import { gitIn } from './mergeFiles';
import { currentBranch, recordBranchCopy } from './sessionCopy';

/**
 * A helper that finished its work in its own folder hands its branch to the merge queue, as a conversation's copy would be. The
 * queue is where it is checked against the newest code and merged in order; adding it merges nothing. The key names the helper
 * within the run, so a branch is recorded and queued once.
 */
export type HelperQueueOutcome = { ok: true; position: number } | { ok: false; reason: string };

export function helperQueueKey(runId: string, helperId: string): string {
  return `helper:${runId}:${helperId}`;
}

export function queueHelperBranch(root: string, key: string, branch: string, title: string): HelperQueueOutcome {
  const from = currentBranch(root);
  if (!from) return { ok: false, reason: 'The project folder is not on a branch, so the queue cannot merge it.' };
  const base = (gitIn(root, ['merge-base', from, branch]).stdout ?? '').trim();
  if (!base) return { ok: false, reason: `${branch} does not share history with ${from}.` };
  recordBranchCopy(root, key, branch, from, base);
  const added = addToQueue(root, key, title);
  if (!added.ok) return added;
  const items = readQueue(root).items;
  const waiting = items.filter((item) => item.status === 'waiting');
  const position = waiting.findIndex((item) => item.branch === branch) + 1;
  return { ok: true, position: position || waiting.length };
}
