import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A visible phone page says it is in use. The gateway has already counted the request; this only answers. */
export async function POST(req: Request) {
  return phoneCaller(req) ? Response.json({ ok: true }) : notThePhone();
}
