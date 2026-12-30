import { readDesign, readHistory, subscribe } from '@/lib/codesign/store';
import type { HistoryEntry } from '@/lib/codesign/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const HEARTBEAT_MS = 15_000;

/**
 * A stream of accepted changes, as server-sent events: one per change, with its revision as the event id. Resumes after
 * `?since=` or the Last-Event-ID header. Live changes wait until the replay has been sent, so nothing is out of order.
 */
export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  if (!(await readDesign(id))) return Response.json({ error: 'There is no such design.' }, { status: 404 });
  const fromQuery = new URL(req.url).searchParams.get('since');
  const since = Math.max(0, Number(fromQuery ?? req.headers.get('last-event-id') ?? 0) || 0);
  const encoder = new TextEncoder();
  let stop: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let last = since;
      let ready = false;
      const pending: HistoryEntry[] = [];
      const write = (entry: HistoryEntry) => {
        if (entry.revision <= last) return;
        last = entry.revision;
        controller.enqueue(encoder.encode(`id: ${entry.revision}\nevent: change\ndata: ${JSON.stringify(entry)}\n\n`));
      };
      stop = subscribe(id, (entry) => (ready ? write(entry) : pending.push(entry)));
      for (const entry of await readHistory(id, since)) write(entry);
      ready = true;
      for (const entry of pending.splice(0)) write(entry);
      heartbeat = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), HEARTBEAT_MS);
    },
    cancel() {
      stop?.();
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
  });
}
