import { NextResponse } from 'next/server';
import { helpersForRun } from '@/lib/code-space/runtime/helperBoard';
import { HELPER_ID } from '@/lib/code-space/runtime/helperSnapshot';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';

export const runtime = 'nodejs';

const RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;

/** Stops a running background helper. It keeps the changes it made; its report reaches the main agent at its next turn. */
export async function POST(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string; helperId: string }> }) {
  const { runId, helperId } = await paramsPromise;
  if (!RUN_ID.test(runId) || !HELPER_ID.test(helperId)) return NextResponse.json({ error: 'That is not a run or helper id.' }, { status: 400 });
  const live = getRunAbortSignal(runId);
  const board = live && !live.aborted ? helpersForRun(runId) : undefined;
  if (!board) return NextResponse.json({ error: 'This run is not active, so its helpers cannot be stopped.' }, { status: 409 });
  const result = board.stop(helperId);
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
