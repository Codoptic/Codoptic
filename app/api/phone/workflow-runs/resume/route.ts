import { z } from 'zod';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { resumeWaitingRun } from '@/lib/code-space/runtime/workflows/workflowResume';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The phone's Approve or Resume for a saved workflow run in Needs you. Same rules as the Mac's route. */
const Body = z.object({ runId: z.string().min(1).max(200), approve: z.string().min(1).max(80).optional() }).strict();

export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: 'That resume request was not understood.' }, { status: 400 });
  const outcome = await resumeWaitingRun(parsed.data);
  if (!outcome.ok) return Response.json({ ok: false, reason: outcome.message }, { status: outcome.status });
  return Response.json({ ok: true, runId: outcome.runId, message: 'Carrying on the workflow run.' }, { status: 202 });
}
