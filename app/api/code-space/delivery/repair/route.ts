import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { startFixForBreak } from '@/lib/code-space/runtime/delivery/actions';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The person's button on a break from someone else's commit: starts one fix in its own copy. Nothing is merged. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as { projectRoot?: unknown; key?: unknown };
  if (typeof body.projectRoot !== 'string' || typeof body.key !== 'string') return Response.json({ error: 'Name the project and the break.' }, { status: 400 });
  const result = await startFixForBreak(body.projectRoot, body.key);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ started: result.value });
}
