import { NextResponse } from 'next/server';
import { z } from 'zod';
import { helpersForRun } from '@/lib/code-space/runtime/helperBoard';
import { HELPER_ID } from '@/lib/code-space/runtime/helperSnapshot';
import { getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;
const Body = z.object({ text: z.string().min(1).max(4000) });

/** Sends a running background helper a note. It reads it at its next step; the helper must be live in this process. */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string; helperId: string }> }) {
  const { runId, helperId } = await paramsPromise;
  if (!RUN_ID.test(runId) || !HELPER_ID.test(helperId)) return NextResponse.json({ error: 'That is not a run or helper id.' }, { status: 400 });
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const live = getRunAbortSignal(runId);
  const board = live && !live.aborted ? helpersForRun(runId) : undefined;
  if (!board) return NextResponse.json({ error: 'This run is not active, so its helpers cannot take a message.' }, { status: 409 });
  const result = board.message(helperId, parsed.data.text);
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
