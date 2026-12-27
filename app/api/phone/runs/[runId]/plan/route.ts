import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { planOf } from '@/lib/remote/planAndCopy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The plan a run wrote, or an earlier version of it. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const asked = Number(new URL(req.url).searchParams.get('version'));
  const plan = await planOf(decodeURIComponent((await params).runId).slice(0, 200), Number.isInteger(asked) && asked > 0 ? asked : undefined);
  return plan ? Response.json(plan) : Response.json({ error: { message: 'That plan is not there any more.' } }, { status: 404 });
}
