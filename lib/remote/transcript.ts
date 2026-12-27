import { runBefore } from './earlier';
import { RunFeed } from './feed';
import { isLive } from './inbox';
import type { FeedItem } from './types';
import { getEventStore } from '@/lib/code-space/runtime';
import { conversationFileName, conversationMarkdown } from '@/lib/code-space/transcript';
import { givenName } from '@/lib/code-space/runtime/conversationList';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { redactSecretsDeep } from '@/lib/security/secrets';

/** A conversation up to this run as a Markdown file: what the person and the agent said, without the steps between. Null when the run is gone. */
export async function transcript(runId: string): Promise<{ name: string; text: string } | null> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return null;
  const feed = new RunFeed(run.request ? { text: run.request, at: run.startedAt } : undefined);
  for (const event of await getEventStore().list(runId)) feed.add(event);
  const parts: FeedItem[][] = [feed.items];
  for (let at = runId, more = true; more;) {
    const before = await runBefore(at);
    if (!before) break;
    parts.unshift(before.items);
    at = before.runId;
    more = before.more;
  }
  const title = (await givenName(run.sessionId)) ?? run.title;
  const said = parts.flat().filter((item) => item.kind === 'you' || item.kind === 'agent');
  const text = conversationMarkdown(title, said.map((item) => ({ id: item.id, role: item.kind === 'you' ? 'user' : 'assistant', content: item.text, createdAt: item.at }) as never));
  return redactSecretsDeep({ name: conversationFileName(title), text }) as { name: string; text: string };
}
