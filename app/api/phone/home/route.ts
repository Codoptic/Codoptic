import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { home, sessionPage } from '@/lib/remote/inbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Without a cursor or a search it is the whole home view; with either it is one page of sessions. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const params = new URL(req.url).searchParams;
  const cursor = params.get('cursor');
  const query = params.get('q');
  const archived = params.get('archived') === '1';
  if (cursor === null && query === null && !archived) return Response.json(await home());
  return Response.json(await sessionPage({ cursor: cursor?.slice(0, 200) ?? undefined, query: query?.slice(0, 200) ?? undefined, archived }));
}
