import { z } from 'zod';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { approveCheck, changeHeld, mergeAnyway, queueProgress, readQueue, settleQueue, removeFromQueue, reorderQueue, runQueue, setQueuePaused, stopQueue } from '@/lib/code-space/runtime/mergeQueue';
import { readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The merge queue on the phone: the same actions as the Mac. A run merges one copy at a time, in order. */
const Body = z.object({
  action: z.enum(['remove', 'reorder', 'pause', 'resume', 'retry', 'skip', 'run', 'approve', 'merge_anyway', 'stop']),
  command: z.string().min(1).max(500).optional(),
  id: z.string().trim().min(1).max(200).optional(),
  order: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  mode: z.enum(['next', 'all']).optional(),
}).strict();

/** The queue as the page shows it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ ok: false, reason: 'That project is no longer on this Mac.' }, { status: 404 });
  if (!queueProgress(project.root)) settleQueue(project.root);
  return Response.json({ ok: true, queue: readQueue(project.root), progress: queueProgress(project.root) });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ ok: false, reason: 'That project is no longer on this Mac.' }, { status: 404 });
  const read = await readJsonBody(req, 64 * 1024);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: 'That queue action is not valid.' }, { status: 400 });
  const { action, id, order, mode, command } = parsed.data;
  const root = project.root;
  if (action === 'stop') {
    const stopped = stopQueue(root);
    return Response.json({ ...stopped, queue: readQueue(root), progress: queueProgress(root) }, { status: stopped.ok ? 200 : 409 });
  }
  if (action === 'run') {
    const ran = await runQueue(root, mode ?? 'all');
    return Response.json({ ...ran, queue: readQueue(root) }, { status: ran.ok ? 200 : 409 });
  }
  if (action === 'pause' || action === 'resume') {
    setQueuePaused(root, action === 'pause');
    return Response.json({ ok: true, queue: readQueue(root) });
  }
  const outcome = action === 'approve'
    ? approveCheck(root, id ?? '', command ?? '')
    : action === 'merge_anyway'
      ? mergeAnyway(root, id ?? '')
      : action === 'remove'
    ? removeFromQueue(root, id ?? '')
    : action === 'reorder'
      ? reorderQueue(root, order ?? [])
      : changeHeld(root, id ?? '', action === 'retry' ? 'retry' : 'skip');
  return Response.json({ ...outcome, queue: readQueue(root) }, { status: outcome.ok ? 200 : 409 });
}

