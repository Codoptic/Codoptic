import { getEventStore } from '@/lib/code-space/runtime';
import type { StoredAgentEvent } from '@/lib/code-space/domain';
import { onRunSignal } from '@/lib/code-space/runtime/runSignals';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { RunFeed } from '@/lib/remote/feed';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { home, isLive } from '@/lib/remote/inbox';
import type { FeedUpdate } from '@/lib/remote/types';
import { redactSecretsDeep } from '@/lib/security/secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PING_MS = 15_000;
const HOME_AFTER_MS = 250;
const FEED_AFTER_MS = 200;

/**
 * Everything the phone page follows, over one connection: what needs the person, and the run on the screen. It starts with
 * the whole picture each time, so a phone that lost its signal is right again as soon as it is back.
 */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = new URL(req.url).searchParams.get('run')?.slice(0, 200) || null;
  const encoder = new TextEncoder();
  const stops: Array<() => void> = [];
  let open = true;
  const close = () => {
    open = false;
    for (const stop of stops.splice(0)) stop();
  };
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, value: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
        } catch {
          close();
        }
      };
      req.signal.addEventListener('abort', () => { close(); try { controller.close(); } catch { /* closed already */ } }, { once: true });

      let homeTimer: ReturnType<typeof setTimeout> | undefined;
      // At a steady pace, not after a quiet moment: a run that has just started is never quiet, and its screen stayed empty.
      const sendHome = () => {
        homeTimer ??= setTimeout(() => void ((homeTimer = undefined), home()).then((view) => send('home', view)).catch((error: unknown) => console.error('[phone] the list was not read', error)), HOME_AFTER_MS);
      };
      stops.push(onRunSignal(sendHome), () => clearTimeout(homeTimer));
      const ping = setInterval(() => send('ping', Date.now()), PING_MS);
      stops.push(() => clearInterval(ping));
      send('ping', Date.now());
      await home().then((view) => send('home', view)).catch((error: unknown) => console.error('[phone] the list was not read', error));

      if (!runId || !open) return;
      const record = await readRunRecord(runId, isLive);
      if (!record) return send('missing', { runId });
      const store = getEventStore();
      const feed = new RunFeed(record.request ? { text: record.request, at: record.startedAt } : undefined);
      let feedTimer: ReturnType<typeof setTimeout> | undefined;
      let loading = true;
      const early: StoredAgentEvent[] = [];
      const push = (reset?: boolean) => {
        feedTimer = undefined;
        const update: FeedUpdate = { runId, ...(reset ? { reset } : {}), ...feed.take() };
        if (reset || update.items.length || update.plan) send('feed', redactSecretsDeep(update));
      };
      // Heard before the history is read, so nothing falls between the two.
      stops.push(store.subscribe(runId, (event) => {
        if (loading) return void early.push(event);
        feed.add(event);
        feedTimer ??= setTimeout(push, FEED_AFTER_MS);
        // An approval that was answered changes what needs the person without changing the run's state.
        if (event.type.startsWith('tool.approv') || event.type === 'tool.rejected') sendHome();
      }), () => clearTimeout(feedTimer));
      for (const event of await store.list(runId)) feed.add(event);
      loading = false;
      for (const event of early) feed.add(event);
      push(true);
    },
    cancel: close,
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } });
}
