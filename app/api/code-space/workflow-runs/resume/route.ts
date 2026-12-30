import { z } from 'zod';
import { resumeWaitingRun } from '@/lib/code-space/runtime/workflows/workflowResume';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/**
 * Carries on a saved workflow run that waits in Needs you. The run is named by its id and the step that waits; the project
 * folder and the approved command are found on the server, from the run's own record.
 */
const Body = z.object({ runId: z.string().min(1).max(200), approve: z.string().min(1).max(80).optional() }).strict();

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: 'That resume request was not understood.' }, { status: 400 });
  const outcome = await resumeWaitingRun(parsed.data);
  if (!outcome.ok) return Response.json({ ok: false, reason: outcome.message }, { status: outcome.status });
  return Response.json({ ok: true, runId: outcome.runId, message: 'Carrying on the workflow run.' }, { status: 202 });
}
