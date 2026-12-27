import { asListed } from '@/lib/code-space/runtime/conversationList';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { recapSince } from '@/lib/remote/recap';
import type { RecapLine } from '@/lib/remote/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What happened since the time the phone last looked, given as milliseconds. A missing or odd time shows nothing. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const since = Number(new URL(req.url).searchParams.get('since'));
  const now = Date.now();
  if (!Number.isFinite(since) || since <= 0 || since > now) return Response.json({ lines: [] satisfies RecapLine[] });
  const records = await asListed(await listRunRecords(isLive, 300));
  return Response.json({ lines: recapSince(records, since) satisfies RecapLine[] });
}
