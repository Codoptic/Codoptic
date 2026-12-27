import { usageExport } from '@/lib/analytics/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The same rows as the page, as CSV or JSON. No ids of runs or sessions are in it. */
export async function GET(req: Request) {
  return usageExport(req.url);
}
