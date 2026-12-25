import { NextResponse } from 'next/server';
import { abortRun } from '@/lib/code-space/runtime/runAbortRegistry';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';

export const runtime = 'nodejs';

/** Stops a live run. `aborted` reports what actually happened: true only when a live run was signalled. */
export async function POST(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (abortRun(runId, 'Run cancelled.')) return NextResponse.json({ aborted: true });
  // A Stop that lands just after the run ended is not a mistake; an id nobody knows is.
  const known = await readRunRecord(runId, () => false);
  if (known) return NextResponse.json({ aborted: false });
  return NextResponse.json({ error: `Run not found: ${runId}`, aborted: false }, { status: 404 });
}
