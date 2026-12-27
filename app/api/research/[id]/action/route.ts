import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { liveSearchAndRead, modelFromSession } from '@/lib/research/model';
import { approvePlan, askInRun, isRunning, resumeRun, startResearch, stopRun } from '@/lib/research/runs';
import { sessionFromBody, SessionBody } from '@/lib/research/session';
import { loadRecord } from '@/lib/research/store';
import { describeError } from '@/lib/research/text';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('stop') }),
  z.object({ action: z.literal('plan'), questions: z.array(z.string().trim().min(1).max(400)).min(1).max(20) }),
  z.object({ action: z.literal('question'), question: z.string().trim().min(1).max(400) }),
  z.object({ action: z.literal('followup'), question: z.string().trim().min(1).max(2000) }).extend(SessionBody.shape),
  z.object({ action: z.literal('resume') }).extend(SessionBody.shape),
]);

/**
 * What a person does to a report: stop a run and keep what is found, add a question to a run that is still looking, or
 * ask a follow-up once the report is done (which starts a new report that continues this one).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const body = parsed.data;
  const record = await loadRecord(id).catch(() => null);
  if (!record) return NextResponse.json({ error: 'There is no such report.' }, { status: 404 });

  if (body.action === 'stop') {
    return stopRun(id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'This report is not running.' }, { status: 409 });
  }
  if (body.action === 'plan') {
    return approvePlan(id, body.questions) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'This plan is not waiting for you any more.' }, { status: 409 });
  }
  if (body.action === 'resume') {
    // Carry on a report that stopped. Its finished questions are not researched again.
    const session = await sessionFromBody(body);
    if (!session.ok) return NextResponse.json({ error: session.error }, { status: 400 });
    const result = await resumeRun(id, { model: modelFromSession(session.session), ...liveSearchAndRead() });
    if (!result.ok) {
      if (result.reason === 'missing') return NextResponse.json({ error: 'There is no such report.' }, { status: 404 });
      if (result.reason === 'complete') return NextResponse.json({ error: 'This report is complete. Ask a follow-up instead.' }, { status: 409 });
      return NextResponse.json({ error: 'This report is already being researched.' }, { status: 409 });
    }
    await result.handle.saved.catch(() => undefined);
    return NextResponse.json({ id }, { status: 202 });
  }
  if (body.action === 'question') {
    if (!isRunning(id)) return NextResponse.json({ error: 'This report is not running. Ask a follow-up instead.' }, { status: 409 });
    if (record.stage !== 'planning' && record.stage !== 'researching' && record.stage !== 'gaps') {
      return NextResponse.json({ error: 'The report is being written, so a new question cannot join it. Ask a follow-up when it is done.' }, { status: 409 });
    }
    return askInRun(id, body.question) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'This report is not running.' }, { status: 409 });
  }
  // followup
  if (isRunning(id) || record.status === 'running') return NextResponse.json({ error: 'Wait for this report to finish before asking a follow-up.' }, { status: 409 });
  const session = await sessionFromBody(body);
  if (!session.ok) return NextResponse.json({ error: session.error }, { status: 400 });
  try {
    const handle = startResearch({ question: body.question, parent: record, ranOn: { providerId: session.session.id, model: session.session.model }, deps: { model: modelFromSession(session.session), ...liveSearchAndRead() } });
    await handle.saved.catch(() => undefined);
    return NextResponse.json({ id: handle.id }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ error: describeError(error) }, { status: 500 });
  }
}
