import { filterFrom, usageView } from '@/lib/analytics/api';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The usage numbers on the phone. Read only, and only from a paired phone. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const filter = filterFrom(req.url);
  if (!filter.ok) return Response.json({ error: { code: 'bad_filter', message: filter.message } }, { status: 400 });
  return Response.json(usageView(filter.filter));
}
