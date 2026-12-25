import { NextResponse } from 'next/server';
import { helperSnapshot } from '@/lib/code-space/runtime/helperSnapshot';

export const runtime = 'nodejs';

/** A run id as the runtime makes it: `run:<time>:<random>`. Anything else is refused before it reaches a store key. */
const RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;

/** The background helpers of one run: name, task, state, time, last step, and whether the report has reached the main agent. */
export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const { runId } = await paramsPromise;
  if (!RUN_ID.test(runId)) return NextResponse.json({ error: 'That is not a run id.' }, { status: 400 });
  const { live, helpers } = await helperSnapshot(runId);
  return NextResponse.json({ live, helpers });
}
