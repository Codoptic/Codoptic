import { filterFrom, usageView } from '@/lib/analytics/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The usage numbers for the Analytics page. Counts only; a bad filter is named in the answer. */
export async function GET(req: Request) {
  const filter = filterFrom(req.url);
  if (!filter.ok) return Response.json({ error: { code: 'bad_filter', message: filter.message } }, { status: 400 });
  return Response.json(usageView(filter.filter));
}
