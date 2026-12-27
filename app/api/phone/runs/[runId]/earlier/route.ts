import { runBefore } from '@/lib/remote/earlier';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What came before this run in its conversation. One run at a time, as the person scrolls up. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const view = await runBefore(decodeURIComponent((await params).runId).slice(0, 200));
  return view ? Response.json(view) : Response.json({ error: { code: 'none', message: 'This is where the conversation begins.' } }, { status: 404 });
}
