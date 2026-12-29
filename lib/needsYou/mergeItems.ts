import path from 'node:path';
import { readQueue, type QueueItem } from '@/lib/code-space/runtime/mergeQueue';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { isLive } from '@/lib/remote/inbox';
import type { NeedItem } from './types';

/**
 * The merge queue's holds, as "Needs you" lists them: a copy waiting for a yes to run a check, or for a conflict to be settled,
 * goes under "Waiting for an answer"; a check that failed, or a copy that could not be merged, goes under "Ready to look at".
 * A copy waiting on another copy, or on a run still working in it, is not a thing to answer, so it is left out.
 */

const LOOK: Partial<Record<NonNullable<QueueItem['hold']>, true>> = { checks: true, other: true, missing: true };

/** The items one project's queue asks for. Read from the saved queue, so an answer given anywhere else drops out on the next look. */
export function queueNeeds(root: string): NeedItem[] {
  const who = `Merge queue in ${path.basename(root) || 'the project'}`;
  const out: NeedItem[] = [];
  for (const item of readQueue(root).items) {
    if (item.status !== 'held' || !item.hold) continue;
    const base = { id: `queue:${item.id}`, who, since: item.updatedAt, at: item.updatedAt, href: `/code?session=${encodeURIComponent(item.sessionId)}`, sessionId: item.sessionId, dismissable: false };
    const why = item.reason ?? '';
    if (item.hold === 'approval') {
      out.push({ ...base, group: 'waiting', kind: 'queue_approval', what: `${item.title}: needs your OK to run ${item.pending ?? 'a check'}` });
    } else if (item.hold === 'conflict') {
      out.push({ ...base, group: 'waiting', kind: 'queue_conflict', what: `${item.title}: conflicts with the project. Settle it on the conflict screen.` });
    } else if (LOOK[item.hold]) {
      out.push({ ...base, group: 'ready', kind: 'queue_held', what: `${item.title}: ${why}` });
    }
  }
  return out;
}

/** Every project with a Code Space run gets its queue read. */
export async function mergeNeeds(): Promise<NeedItem[]> {
  const roots = [...new Set((await listRunRecords(isLive, Number.POSITIVE_INFINITY)).map((run) => run.projectRoot).filter((root): root is string => Boolean(root)))];
  return roots.flatMap((root) => {
    try {
      return queueNeeds(root);
    } catch {
      return [];
    }
  });
}
