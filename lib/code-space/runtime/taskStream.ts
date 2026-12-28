import { createSafeSseWriter, SSE_KEEPALIVE_FRAME, SSE_KEEPALIVE_MS } from './safeSseWriter';

const LOOK_MS = 400;

/** True when the caller asked for a live conversation rather than one snapshot. */
export function wantsTaskStream(req: Request): boolean {
  const url = new URL(req.url);
  return url.searchParams.get('stream') === '1' || (req.headers.get('accept') ?? '').includes('text/event-stream');
}

/**
 * Stream one task's conversation as it changes. The first snapshot is sent at once, then only when the JSON changes.
 * A missing task ends the stream. The client abort closes it.
 */
export function streamTaskDetail(req: Request, load: () => Promise<unknown | null>, watch?: (tick: () => void) => () => void): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const writer = createSafeSseWriter(controller, req.signal);
      let last = '';
      let gone = false;
      const tick = async () => {
        if (gone || writer.closed) return;
        const detail = await load().catch(() => null);
        if (gone || writer.closed) return;
        if (detail == null) {
          writer.write('event: gone\ndata: {}\n\n');
          stop();
          return;
        }
        const json = JSON.stringify(detail);
        if (json !== last) {
          last = json;
          writer.write(`data: ${json}\n\n`);
        }
      };
      const every = setInterval(() => void tick(), LOOK_MS);
      const unwatch = watch?.(() => void tick());
      const ping = setInterval(() => writer.write(SSE_KEEPALIVE_FRAME), SSE_KEEPALIVE_MS);
      const stop = () => {
        if (gone) return;
        gone = true;
        clearInterval(every);
        clearInterval(ping);
        unwatch?.();
        writer.close();
      };
      req.signal.addEventListener('abort', stop, { once: true });
      void tick();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' },
  });
}
