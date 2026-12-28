import { NextResponse } from 'next/server';
import { requestForegroundDetach } from '@/lib/code-space/runtime/foregroundDetach';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';

export const runtime = 'nodejs';

/** Sends the command this run is waiting on to the background, the same as Ctrl+B. */
export async function POST(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (requestForegroundDetach(runId)) return NextResponse.json({ detached: true });
  const known = await readRunRecord(runId, () => false);
  if (known) return NextResponse.json({ detached: false });
  return NextResponse.json({ error: `Run not found: ${runId}`, detached: false }, { status: 404 });
}
