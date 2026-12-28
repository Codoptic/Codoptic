import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { listTasks, messageTask, readTask, stopTasks } from '@/lib/code-space/runtime/taskBoard';
import { onHelperWorkChange } from '@/lib/code-space/runtime/helperWork';
import { streamTaskDetail, wantsTaskStream } from '@/lib/code-space/runtime/taskStream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Whose = { sessionId: z.string().min(1).max(200), runId: z.string().regex(/^run:[0-9]{1,16}:[a-z0-9]{1,16}$/).optional() };
const Query = z.object({ ...Whose, task: z.string().min(1).max(200).optional(), stream: z.enum(['1']).optional() });
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('stop'), ...Whose, task: z.string().min(1).max(200) }),
  z.object({ action: z.literal('stop-all'), ...Whose }),
  z.object({ action: z.literal('message'), ...Whose, task: z.string().min(1).max(200), text: z.string().trim().min(1).max(4_000) }),
]);

/** What a conversation has going in the background, or with `task`, what that one has done so far. */
export async function GET(req: Request): Promise<Response> {
  const query = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) return Response.json({ error: 'Name the conversation.' }, { status: 400 });
  const { sessionId, runId, task } = query.data;
  if (task === undefined) return Response.json(await listTasks(sessionId, runId));
  if (wantsTaskStream(req)) {
    const helper = task.startsWith('helper:') ? task.slice(task.lastIndexOf('/') + 1) : '';
    const helperRun = task.startsWith('helper:') ? task.slice('helper:'.length, task.lastIndexOf('/')) : '';
    return streamTaskDetail(req, () => readTask(sessionId, runId, task), helper ? (tick) => onHelperWorkChange((changedRun, id) => {
      if (changedRun === helperRun && id === helper) tick();
    }) : undefined);
  }
  const detail = await readTask(sessionId, runId, task);
  return detail ? Response.json(detail) : Response.json({ error: 'That task is no longer kept.' }, { status: 404 });
}

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const { sessionId, runId } = body.data;
  if (body.data.action === 'message') {
    const sent = await messageTask(sessionId, runId, body.data.task, body.data.text);
    return sent.ok ? Response.json({ text: sent.text }) : Response.json({ error: sent.text }, { status: 409 });
  }
  const stopped = await stopTasks(sessionId, runId, body.data.action === 'stop' ? body.data.task : undefined);
  return stopped || body.data.action === 'stop-all' ? Response.json({ stopped }) : Response.json({ error: 'It had already ended.' }, { status: 409 });
}
