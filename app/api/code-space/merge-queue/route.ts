import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { addToQueue, changeHeld, readQueue, removeFromQueue, reorderQueue, runQueue, setQueuePaused } from '@/lib/code-space/runtime/mergeQueue';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/**
 * The project's merge queue: the copies waiting to be merged, in order. A change is one request; a run merges the next copy or
 * every waiting copy that passes, one at a time.
 */
const Body = z.object({
  projectRoot: z.string().min(1).max(4_096).refine((value) => path.isAbsolute(value), { message: 'The project path must be absolute.' }),
  action: z.enum(['list', 'add', 'remove', 'reorder', 'pause', 'resume', 'retry', 'skip', 'run']),
  sessionId: z.string().trim().min(1).max(200).optional(),
  id: z.string().trim().min(1).max(200).optional(),
  order: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  mode: z.enum(['next', 'all']).optional(),
}).strict();

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) return Response.json({ ok: false, reason: 'That project folder does not exist on this Mac.' }, { status: 400 });
  const root = guarded.resolved;
  const { action, sessionId, id, order, mode } = parsed.data;
  if (action === 'list') return Response.json({ ok: true, queue: readQueue(root) });
  if (action === 'pause' || action === 'resume') {
    setQueuePaused(root, action === 'pause');
    return Response.json({ ok: true, queue: readQueue(root) });
  }
  if (action === 'run') {
    const ran = await runQueue(root, mode ?? 'all');
    return Response.json({ ...ran, queue: readQueue(root) }, { status: ran.ok ? 200 : 409 });
  }
  const outcome = action === 'add'
    ? addToQueue(root, sessionId ?? '')
    : action === 'remove'
      ? removeFromQueue(root, id ?? '')
      : action === 'reorder'
        ? reorderQueue(root, order ?? [])
        : changeHeld(root, id ?? '', action === 'retry' ? 'retry' : 'skip');
  return Response.json({ ...outcome, queue: readQueue(root) }, { status: outcome.ok ? 200 : 409 });
}
