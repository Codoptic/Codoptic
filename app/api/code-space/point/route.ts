import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { livePreview } from '@/lib/code-space/pointing/preview';
import { guardPath } from '@/lib/security/pathGuard';
import { openPreview, pointedTabs, startPointing, stopPointing, takePicks } from '@/lib/code-space/pointing/session';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('tabs') }),
  z.object({ do: z.literal('start'), tabId: z.number().int().positive() }),
  z.object({ do: z.literal('take'), cursor: z.number().int().min(0).max(1_000_000_000) }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('preview'), projectRoot: z.string().min(1).max(4_096) }),
  z.object({ do: z.literal('open'), projectRoot: z.string().min(1).max(4_096) }),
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
  if (body.do === 'preview' || body.do === 'open') {
    // The project folder decides which app is meant, so it is checked the way the neighbouring routes check theirs.
    const guarded = guardPath(body.projectRoot);
    if (!guarded.ok) return NextResponse.json({ error: guarded.reason }, { status: 400 });
    if (body.do === 'open') return NextResponse.json(await openPreview(guarded.resolved));
    const live = await livePreview(guarded.resolved);
    return NextResponse.json({ origin: live && live !== 'down' ? live.origin : null });
  }
  await stopPointing();
  return NextResponse.json({ ok: true });
}
