import { getEventStore } from '@/lib/code-space/runtime';
import { getCodeSpaceStore } from '@/lib/code-space/runtime/serverStore';
import { getRunAbortSignal, isRunWindingDown } from '@/lib/code-space/runtime/runAbortRegistry';
import { attachClient } from '@/lib/code-space/runtime/runClients';

export const runtime = 'nodejs';

const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled', 'run.paused']);

export async function GET(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const lastEventId = req.headers.get('Last-Event-ID') ?? new URL(req.url).searchParams.get('lastEventId') ?? undefined;
  const store = getEventStore();

  const events = await store.list(params.runId);
  const live = getRunAbortSignal(params.runId);
  const isLive = Boolean(live && !live.aborted);
  if (!events.length && !isLive) {
    // Without this an unknown id answered 200 with a stream that never closed, so a client could not tell a typo from a quiet run.
    return Response.json({ error: `Run not found: ${params.runId}` }, { status: 404 });
  }
  const last = events[events.length - 1];
  // A run told to stop is still writing its ending: no restart is reported for it (QA2 F5).
  if (!isLive && !isRunWindingDown(params.runId) && last && !TERMINAL.has(last.type)) {
    // A run the store already shows as finished or cancelled may not have written its last event yet (a Stop race).
    // That is not a restart, so it gets no ending from here (audit F15).
    const record = (await getCodeSpaceStore().read()).runs.find((run) => run.id === params.runId);
    const finished = record?.status === 'completed' || record?.status === 'failed' || record?.status === 'cancelled';
    if (!finished) {
      await store.emit({
        type: 'run.failed',
        runId: params.runId,
        projectId: last.projectId,
        sessionId: last.sessionId,
        payload: { message: 'The run ended unexpectedly (the server restarted before it finished). Send the task again to continue.' },
      });
    }
  }
  // Count this connection as a client of the run while it is open, so a headless run's lease starts only when none are left.
  if (isLive) {
    const detach = attachClient(params.runId);
    if (req.signal.aborted) detach();
    else req.signal.addEventListener('abort', detach, { once: true });
  }
  return new Response(store.stream(params.runId, req.signal, lastEventId ?? undefined), {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
