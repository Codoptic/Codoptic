import { NextResponse } from 'next/server';
import { z } from 'zod';
import { dismiss } from '@/lib/needsYou/dismissed';
import { needsYou } from '@/lib/needsYou/collect';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** Waves away one item that can be waved away. The list is read again, so the answer shows what is left. */
const Body = z.object({ id: z.string().min(1).max(300) });

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ ok: false, error: 'That is not an item of Needs you.' }, { status: 400 });
  const list = await needsYou();
  const item = [...list.groups.wrong].find((candidate) => candidate.id === body.data.id);
  if (!item) return NextResponse.json({ ok: false, error: 'That is already gone from Needs you.' }, { status: 409 });
  await dismiss(item.id, item.at);
  return NextResponse.json({ ok: true, ...(await needsYou()) });
}
