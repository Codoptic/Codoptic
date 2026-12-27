import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { journalRounds } from '@/lib/remote/reports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The stage journal of the conversation a run belongs to. Read only. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const run = await readRunRecord(decodeURIComponent((await params).runId), isLive);
  if (!run) return Response.json({ rounds: [] });
  return Response.json({ rounds: await journalRounds(run.sessionId) });
}
