import { z } from 'zod';
import { beginSetup, planView, setupView } from '@/lib/speech/setup';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({
  download: z.boolean().optional(),
  resume: z.boolean().optional(),
});

/** Progress of Set up, and what it would do. The plan is worked out only while nothing is running. */
export async function GET() {
  const view = setupView();
  if (view.status === 'running') return Response.json({ ...view, plan: null });
  return Response.json({ ...view, plan: await planView({ download: true }) });
}

/** Starts Set up on the person's click. Retry resumes from the step that failed. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const { started, plan } = await beginSetup({ download: parsed.data.download ?? true, resume: parsed.data.resume ?? false });
  if (!plan.python) return Response.json({ ...setupView(), error: plan.pythonProblem }, { status: 422 });
  if (!started) return Response.json({ ...setupView(), error: 'Set up is already running.' }, { status: 409 });
  return Response.json({ ...setupView(), plan: null }, { status: 202 });
}
