import { sourcesView } from '@/lib/analytics/import/api';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Other agents' usage on the phone: the same state and report as the desktop, read only, and only from a paired phone. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const raw = new URL(req.url).searchParams.get('days');
  const days = raw === null ? 30 : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    return Response.json({ error: { code: 'bad_days', message: 'Use a whole number of days from 1 to 366.' } }, { status: 400 });
  }
  return Response.json(sourcesView(days));
}
