import path from 'node:path';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { approveOpen, startFixForBreak } from '@/lib/code-space/runtime/delivery/actions';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The yes or fix given in Needs you. The same checks as the Issues tab: a pull request opens only from a ready run, a fix starts once. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const body = (read.value ?? {}) as Record<string, unknown>;
  const projectRoot = typeof body.projectRoot === 'string' ? body.projectRoot : '';
  const key = typeof body.key === 'string' ? body.key : '';
  if (!path.isAbsolute(projectRoot) || !key) return Response.json({ error: 'That item is not known.' }, { status: 400 });
  const choice = body.choice;
  const outcome =
    choice === 'review' || choice === 'draft'
      ? await approveOpen(projectRoot, key, choice)
      : choice === 'fix'
        ? await startFixForBreak(projectRoot, key)
        : null;
  if (!outcome) return Response.json({ error: 'Choose what to do.' }, { status: 400 });
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
  return Response.json({ ok: true });
}
