import { NextResponse } from 'next/server';
import { z } from 'zod';
import { enqueueSteer, listQueuedSteer } from '@/lib/code-space/runtime/steerQueue';
import { listParkedToolCalls } from '@/lib/code-space/runtime/pendingToolApproval';
import { abortRun, getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { getEventStore } from '@/lib/code-space/runtime';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const Body = z.object({
  text: z.string().min(1),
  mode: z.enum(['queue', 'steer', 'interrupt']).optional().default('queue'),
});

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: requestProblem(parsed.error) }, { status: 400 });
  // Steering a run that is not live used to return 200 and park the text in memory forever, so the UI
  // believed the agent had heard it. Only an active run can be steered.
  const live = getRunAbortSignal(params.runId);
  if (!live || live.aborted) {
    return NextResponse.json({ error: 'This run is not active, so it cannot be steered. Send your message as a new task.' }, { status: 404 });
  }
  let message: ReturnType<typeof enqueueSteer>;
  try {
    message = enqueueSteer(params.runId, parsed.data.text, parsed.data.mode);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 429 });
  }
  if (parsed.data.mode === 'interrupt') abortRun(params.runId, parsed.data.text);
  const run = await readRunRecord(params.runId, () => true);
  await getEventStore().emit({ type: 'user.steering', projectId: run?.projectName, sessionId: run?.sessionId, runId: params.runId, payload: message });
  // The run reads its queue between turns, and a call waiting for an approval holds the run: say so, so the page can tell the
  // person the message is queued behind that question and is not being ignored (QA2 F4).
  const waitingForApproval = listParkedToolCalls(params.runId).length > 0;
  return NextResponse.json(waitingForApproval ? { message, waitingForApproval } : { message });
}

/** The messages this run has not read yet, so the page can show them and let the person edit or remove one. */
export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const live = getRunAbortSignal(params.runId);
  if (!live || live.aborted) return NextResponse.json({ messages: [] });
  return NextResponse.json({ messages: listQueuedSteer(params.runId) });
}
