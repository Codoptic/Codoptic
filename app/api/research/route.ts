import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { liveSearchAndRead, modelFromSession } from '@/lib/research/model';
import { startResearch } from '@/lib/research/runs';
import { sessionFromBody, SessionBody } from '@/lib/research/session';
import { listRecords } from '@/lib/research/store';

export const runtime = 'nodejs';

/** Stored reports, newest first, without their text. */
export async function GET() {
  return NextResponse.json({ reports: await listRecords() });
}

const Body = z.object({ question: z.string().trim().min(3).max(2000), reviewPlan: z.boolean().optional() }).extend(SessionBody.shape);

/** Starts a report. Its plan waits for the person unless they asked to go straight on. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Type a question first.' }, { status: 400 });
  const session = await sessionFromBody(parsed.data, 'research');
  if (!session.ok) return NextResponse.json({ error: session.error, ...(session.code ? { code: session.code } : {}) }, { status: 400 });
  const { id, saved } = startResearch({ question: parsed.data.question, reviewPlan: parsed.data.reviewPlan ?? true, ranOn: { providerId: session.session.id, model: session.session.model }, deps: { model: modelFromSession(session.session), ...liveSearchAndRead() } });
  await saved.catch(() => undefined);
  return NextResponse.json({ id }, { status: 202 });
}
