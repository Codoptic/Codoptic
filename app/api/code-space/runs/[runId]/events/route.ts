import { NextResponse } from 'next/server';
import { getEventStore } from '@/lib/code-space/runtime';
import { pageEvents, parseEventPageQuery } from '@/lib/code-space/runtime/eventPaging';

export const runtime = 'nodejs';

/**
 * A page of a run's events. `after` is the sequence the caller already has (default 0); `limit` is capped at 2000.
 * `events` keeps its old name, so a caller that reads only that field still works (audit durability F11).
 */
export async function GET(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const query = parseEventPageQuery(new URL(req.url).searchParams);
  if ('error' in query) return NextResponse.json({ error: query.error }, { status: 400 });
  const page = pageEvents(await getEventStore().list(params.runId, query.after), query.after, query.limit);
  return NextResponse.json(page);
}
