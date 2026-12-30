import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { approveOpen } from '@/lib/code-space/runtime/delivery/actions';
import { lineFor } from '@/lib/code-space/runtime/delivery/view';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The person's yes: opens the pull request of a ready run, as a review or a draft. Nothing else is opened from here. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as { projectRoot?: unknown; key?: unknown; mode?: unknown };
  if (typeof body.projectRoot !== 'string' || typeof body.key !== 'string') return Response.json({ error: 'Name the project and the issue.' }, { status: 400 });
  const mode = body.mode === 'draft' ? 'draft' : 'review';
  const result = await approveOpen(body.projectRoot, body.key, mode);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ line: lineFor(result.entry) });
}
