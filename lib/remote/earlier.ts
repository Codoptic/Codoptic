import { getEventStore } from '@/lib/code-space/runtime';
import { takenBackRuns } from '@/lib/code-space/runtime/conversationList';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { RunFeed } from './feed';
import { isLive } from './inbox';
import type { EarlierView } from './types';

/** The run before this one in the same conversation, as the phone reads it. Null when this was the first. */
export async function runBefore(runId: string): Promise<EarlierView | null> {
  const records = await listRunRecords(isLive, Number.POSITIVE_INFINITY);
  const from = records.find((run) => run.runId === runId);
  if (!from) return null;
  // Newest first, so the first that started before it is the one right above.
  const gone = await takenBackRuns();
  const [before, another] = records.filter((run) => !gone.has(run.runId) && run.sessionId === from.sessionId && !run.comparisonId && run.startedAt < from.startedAt);
  if (!before) return null;
  const feed = new RunFeed(before.request ? { text: before.request, at: before.startedAt } : undefined);
  for (const event of await getEventStore().list(before.runId)) feed.add(event);
  return redactSecretsDeep({ runId: before.runId, items: feed.items, more: Boolean(another) }) as EarlierView;
}
