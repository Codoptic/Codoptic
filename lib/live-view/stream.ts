import { watchScreen } from './hub';
import type { ScreenMessage } from './types';

/** The live view as an event stream. A viewer that cannot keep up misses pictures, never states, and holds nobody else up. */
export function screenStream(runId: string, signal: AbortSignal, everyMs = 0): Response {
  const encoder = new TextEncoder();
  let stop = () => undefined as void;
  let waiting: ScreenMessage | null = null;
  let sentAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (message: ScreenMessage) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`)); } catch { stop(); }
      };
      const flush = () => {
        timer = undefined;
        if (!waiting) return;
        const left = Math.max(sentAt + everyMs - Date.now(), (controller.desiredSize ?? 1) <= 0 ? 60 : 0);
        if (left > 0) { timer = setTimeout(flush, left); return; }
        send(waiting);
        waiting = null;
        sentAt = Date.now();
      };
      const off = watchScreen(runId, (message) => {
        if (message.type !== 'frame') return send(message);
        waiting = message;
        if (!timer) flush();
      });
      beat = setInterval(() => { try { controller.enqueue(encoder.encode(': still here\n\n')); } catch { stop(); } }, 15_000);
      stop = () => {
        stop = () => undefined;
        off();
        clearTimeout(timer);
        clearInterval(beat);
        try { controller.close(); } catch { /* closed already */ }
      };
      if (signal.aborted) stop();
      else signal.addEventListener('abort', () => stop(), { once: true });
    },
    cancel() { stop(); },
  }, { highWaterMark: 4 });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store, no-transform', Connection: 'keep-alive' } });
}
