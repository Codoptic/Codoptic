import { addAlertTab, type AlertNotice } from '@/lib/alerts/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KEEP_ALIVE_MS = 25_000;

/** Alerts for an open page, as they happen. `notify=1` means the page may show system notifications itself. */
export function GET(req: Request) {
  const notify = new URL(req.url).searchParams.get('notify') === '1';
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const remove = addAlertTab({ notify, send: (notice: AlertNotice) => write(`data: ${JSON.stringify(notice)}\n\n`) });
      const beat = setInterval(() => write(': still here\n\n'), KEEP_ALIVE_MS);
      stop = () => {
        clearInterval(beat);
        remove();
        try {
          controller.close();
        } catch {
          // Already closed by the browser.
        }
      };
      req.signal.addEventListener('abort', () => stop(), { once: true });
      write(': connected\n\n');
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}
