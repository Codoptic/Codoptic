import { changeSource, sourcesView } from '@/lib/analytics/import/api';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The state of the imported agents and their report for `?days=` (1 to 366, default 30). Reads the record; never scans. */
export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get('days');
  const days = raw === null ? 30 : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    return Response.json({ error: { code: 'bad_days', message: 'Use a whole number of days from 1 to 366.' } }, { status: 400 });
  }
  return Response.json(sourcesView(days));
}

/** Turns a source on or off, or starts a rescan. The same guards as the other Analytics writes: the request guard and the API token. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  return changeSource(read.value);
}
