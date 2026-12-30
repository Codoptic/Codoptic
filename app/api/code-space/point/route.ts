import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { knownPreview } from '@/lib/code-space/pointing/preview';
import { openPreview, pointedTabs, startPointing, stopPointing, takePicks } from '@/lib/code-space/pointing/session';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('tabs') }),
  z.object({ do: z.literal('start'), tabId: z.number().int().positive() }),
  z.object({ do: z.literal('take'), cursor: z.number().int().min(0).max(1_000_000_000) }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('preview') }),
  z.object({ do: z.literal('open') }),
]);

/** "Point at the preview": the composer asks for the shared tabs, starts on one, takes the picks as they come, and stops. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const body = parsed.data;
  if (body.do === 'tabs') return NextResponse.json(await pointedTabs());
  if (body.do === 'start') return NextResponse.json(await startPointing(body.tabId));
  if (body.do === 'take') return NextResponse.json(takePicks(body.cursor));
  if (body.do === 'preview') return NextResponse.json({ origin: knownPreview()?.origin ?? null });
  if (body.do === 'open') return NextResponse.json(await openPreview());
  await stopPointing();
  return NextResponse.json({ ok: true });
}
