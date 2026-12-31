import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AskKeyError, askKeyView, setAskKey, tryAskKey } from '@/lib/ask-key/runtime';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('do', [
  // Any part can be sent alone: the switch, the shortcut or Start at login. The port is the one this page was loaded from.
  z.object({
    do: z.literal('set'),
    on: z.boolean().optional(),
    shortcut: z.string().trim().min(1).max(40).optional(),
    login: z.boolean().optional(),
  }).strict(),
  z.object({ do: z.literal('try') }).strict(),
]);

export async function GET() {
  return NextResponse.json(askKeyView());
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  try {
    if (parsed.data.do === 'try') await tryAskKey();
    else {
      const { do: _ignored, ...change } = parsed.data;
      const port = Number(new URL(req.url).port) || 3230;
      await setAskKey({ ...change, port });
    }
    return NextResponse.json(askKeyView());
  } catch (error) {
    const known = error instanceof AskKeyError;
    if (!known) console.error('[ask box]', error);
    return NextResponse.json({ error: known ? error.message : 'That did not work. Try again.' }, { status: known ? 409 : 500 });
  }
}
