import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BrowserError } from '@/lib/browser-bridge/types';
import { helper, macControlView, setMacControl } from '@/lib/mac-control/helper';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('on') }),
  z.object({ do: z.literal('off') }),
  // Shows macOS's own question. Only the person can answer it.
  z.object({ do: z.literal('allow'), what: z.enum(['accessibility', 'screen']) }),
]);

export async function GET() {
  return NextResponse.json(await macControlView());
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  try {
    if (parsed.data.do === 'allow') await (await helper()).send('allow', { what: parsed.data.what });
    else await setMacControl(parsed.data.do === 'on');
    return NextResponse.json(await macControlView());
  } catch (error) {
    const known = error instanceof BrowserError;
    if (!known) console.error('[mac control]', error);
    return NextResponse.json({ error: known ? error.message : 'That did not work. Try again.' }, { status: known ? 409 : 500 });
  }
}
