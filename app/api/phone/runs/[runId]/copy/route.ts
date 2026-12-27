import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { copyOf } from '@/lib/remote/planAndCopy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Where a session's own copy of the project stands: its branch and what is on it. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const copy = await copyOf(decodeURIComponent((await params).runId).slice(0, 200));
  return copy ? Response.json(copy) : Response.json({ error: { message: 'This session has no copy to merge any more.' } }, { status: 404 });
}
