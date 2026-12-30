import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { locateWorkflowRun } from '@/lib/code-space/runtime/workflows/workflowResume';
import { workflowRunsDir } from '@/lib/code-space/runtime/workflows/workflowChat';
import { loadRun, RUN_ID } from '@/lib/code-space/runtime/workflows/workflowStore';
import { phoneWorkflowView } from '@/lib/needsYou/workflowSteps';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One saved workflow run, for the phone's Needs you: its steps and which wait for an OK. Read only. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = new URL(req.url).searchParams.get('runId') ?? '';
  if (!RUN_ID.test(runId)) return Response.json({ ok: false, reason: 'That is not a workflow run id.' }, { status: 400 });
  const root = await locateWorkflowRun(runId);
  const loaded = root ? loadRun(workflowRunsDir(root), runId) : null;
  if (!loaded) return Response.json({ ok: false, reason: 'That workflow run is no longer on this Mac.' }, { status: 404 });
  return Response.json({ ok: true, ...phoneWorkflowView(loaded.run, loaded.nodes) });
}
