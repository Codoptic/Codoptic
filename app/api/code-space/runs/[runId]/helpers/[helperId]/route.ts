import { NextResponse } from 'next/server';
import { HELPER_ID, helperSnapshot } from '@/lib/code-space/runtime/helperSnapshot';

export const runtime = 'nodejs';

const RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;

/** One helper of a run, with its report once it has ended. */
export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string; helperId: string }> }) {
  const { runId, helperId } = await paramsPromise;
  if (!RUN_ID.test(runId) || !HELPER_ID.test(helperId)) return NextResponse.json({ error: 'That is not a run or helper id.' }, { status: 400 });
  const { helpers } = await helperSnapshot(runId);
  const helper = helpers.find((item) => item.id === helperId);
  if (!helper) return NextResponse.json({ error: `Helper ${helperId} is not in this run.` }, { status: 404 });
  return NextResponse.json({ helper });
}
