import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { askToResolveCopy } from '@/lib/code-space/runtime/copyResolve';
import { copyInUse, deleteSessionCopy, mergeSessionCopy, sessionCopyStatus } from '@/lib/code-space/runtime/sessionCopy';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/**
 * A conversation's own copy of the project, for its card: see the changes, merge them into the branch it started from, or
 * delete the copy folder. One route, so the card and its checks name the same action.
 */
const CopyBody = z
  .object({
    projectRoot: z.string().min(1).max(4_096).refine((value) => path.isAbsolute(value), { message: 'The project path must be absolute.' }),
    sessionId: z.string().trim().min(1).max(200),
    action: z.enum(['status', 'merge', 'delete', 'resolve']),
    /** Delete anyway, after the person has been asked about what would be lost. */
    force: z.boolean().optional(),
    /** A merge that conflicts is held open for the conflict screen instead of being undone. */
    keep: z.boolean().optional(),
  })
  .strict();

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = CopyBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) return Response.json({ error: 'That project folder does not exist on this Mac.' }, { status: 400 });
  const { sessionId, action, force, keep } = parsed.data;
  if (action === 'status') {
    const status = sessionCopyStatus(guarded.resolved, sessionId);
    return status ? Response.json({ ok: true, status }) : Response.json({ ok: false, error: 'This conversation has no copy of the project.' }, { status: 404 });
  }
  // A run still working in the copy keeps it: merging or deleting it now would pull files out from under that run.
  if (await copyInUse(guarded.resolved, sessionId)) {
    return Response.json({ ok: false, reason: 'A run is still working in this copy. Wait for it to finish or stop it, then try again.' }, { status: 409 });
  }
  if (action === 'resolve') {
    const sent = await askToResolveCopy(guarded.resolved, sessionId);
    return Response.json(sent, { status: sent.ok ? 200 : 409 });
  }
  if (action === 'merge') {
    const merged = mergeSessionCopy(guarded.resolved, sessionId, { keepOnConflict: keep === true });
    return Response.json(merged, { status: merged.ok ? 200 : 409 });
  }
  const deleted = deleteSessionCopy(guarded.resolved, sessionId, { force });
  if ('needsConfirm' in deleted) return Response.json(deleted, { status: 409 });
  return Response.json(deleted, { status: deleted.ok ? 200 : 409 });
}
