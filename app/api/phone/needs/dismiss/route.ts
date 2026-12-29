import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { dismiss } from '@/lib/needsYou/dismissed';
import { needsYou } from '@/lib/needsYou/collect';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({ id: z.string().min(1).max(300) });

/** Waves away one item that can be waved away. Only the phone's own view is checked, so a private Tic item cannot be named here. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ ok: false, error: 'That is not an item of Needs you.' }, { status: 400 });
  const item = (await needsYou({ phone: true })).groups.wrong.find((candidate) => candidate.id === body.data.id);
  if (!item) return Response.json({ ok: false, error: 'That is already gone from Needs you.' }, { status: 409 });
  await dismiss(item.id, item.at);
  return Response.json({ ok: true, ...(await needsYou({ phone: true })) });
}
