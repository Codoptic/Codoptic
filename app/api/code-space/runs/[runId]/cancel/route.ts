import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { RunManager } from '@/lib/code-space/runtime';
import { abortRun } from '@/lib/code-space/runtime/runAbortRegistry';

export const runtime = 'nodejs';

export async function POST(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  // `aborted` reports what actually happened: true only when a live run was signalled.
  const aborted = abortRun(params.runId, 'Run cancelled.');
  try {
    return NextResponse.json({ run: await new RunManager().cancelRun(params.runId), aborted });
  } catch (error) {
    // A live run that has no stored record was still stopped, so that is success; nothing live and nothing stored is a 404.
    if (aborted) return NextResponse.json({ run: null, aborted });
    return NextResponse.json({ error: toPublicError(error, 'The run could not be cancelled.').message, aborted }, { status: 404 });
  }
}
