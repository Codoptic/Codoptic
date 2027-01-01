import { z } from 'zod';
import { alwaysOnView, AlwaysOnError, setAlwaysOn } from '@/lib/power/alwaysOn';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ on: z.boolean() });

export async function GET() {
  return Response.json(alwaysOnView());
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose on or off.' }, { status: 400 });
  // The port is the one this page was opened from, so the login start opens the same address.
  const port = Number(new URL(req.url).port) || 3000;
  try {
    return Response.json(await setAlwaysOn(parsed.data.on, port));
  } catch (error) {
    if (error instanceof AlwaysOnError) return Response.json({ error: error.message }, { status: 409 });
    return Response.json({ error: 'Tic always on could not be changed. Try again.' }, { status: 500 });
  }
}
