import { DESIGN_ID, subscribe } from '@/lib/codesign/store';

type Params = { params: Promise<{ id: string }> };

/** Changes made to this design by anyone else, as they are accepted. A heartbeat keeps the connection open. */
export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return new Response('No such design.', { status: 404 });
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      send('ready', { id });
      const off = subscribe(id, (entry) => send('change', { revision: entry.revision, by: entry.by, label: entry.label, requestId: entry.requestId }));
      const beat = setInterval(() => controller.enqueue(encoder.encode(': beat\n\n')), 25_000);
      cleanup = () => {
        clearInterval(beat);
        off();
      };
      req.signal.addEventListener('abort', () => {
        cleanup();
        controller.close();
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' } });
}
