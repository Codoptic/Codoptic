import { notFound } from '@/lib/costudio/api';
import { onChatChange } from '@/lib/costudio/chat';
import { jobQueue } from '@/lib/costudio/service';
import { onProjectChange, PROJECT_ID, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;

/** A stream of changes, chat updates and job updates for one film, as server-sent events, so a screen shows them as they happen. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  const encoder = new TextEncoder();
  let stops: Array<() => void> = [];
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      stops.push(onProjectChange(id, (e) => write('change', e)));
      stops.push(onChatChange(id, () => write('chat', {})));
      stops.push((await jobQueue()).onJobChange(id, (job) => write('job', job)));
      heartbeat = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), HEARTBEAT_MS);
    },
    cancel() {
      for (const stop of stops) stop();
      stops = [];
      if (heartbeat) clearInterval(heartbeat);
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } });
}
