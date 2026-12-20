import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getEventStore } from '@/lib/code-space/runtime';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { editQueuedSteer, removeQueuedSteer } from '@/lib/code-space/runtime/steerQueue';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ text: z.string().trim().min(1).max(20_000) });

type Params = { params: Promise<{ runId: string; messageId: string }> };

const GONE = 'That message was already read by the run, or the run is not active.';

/** Edit a message that is still waiting. It keeps its place in the queue. */
export async function PATCH(req: Request, { params: paramsPromise }: Params) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'The message needs some text.' }, { status: 400 });
  const live = getRunAbortSignal(params.runId);
  if (!live || live.aborted) return NextResponse.json({ error: GONE }, { status: 404 });
  const result = editQueuedSteer(params.runId, params.messageId, parsed.data.text);
  if (result === 'not_found' || result === 'not_queued') return NextResponse.json({ error: GONE }, { status: 404 });
  if (result === 'empty') return NextResponse.json({ error: 'The message needs some text.' }, { status: 400 });
  await getEventStore().emit({ type: 'user.steering.edited', runId: params.runId, payload: { id: result.id, text: result.text } });
  return NextResponse.json({ message: result });
}

/** Take a message back before the run reads it. */
export async function DELETE(_req: Request, { params: paramsPromise }: Params) {
  const params = await paramsPromise;
  const live = getRunAbortSignal(params.runId);
  if (!live || live.aborted) return NextResponse.json({ error: GONE }, { status: 404 });
  const result = removeQueuedSteer(params.runId, params.messageId);
  if (result !== 'removed') return NextResponse.json({ error: GONE }, { status: 404 });
  await getEventStore().emit({ type: 'user.steering.removed', runId: params.runId, payload: { id: params.messageId } });
  return NextResponse.json({ removed: params.messageId });
}
