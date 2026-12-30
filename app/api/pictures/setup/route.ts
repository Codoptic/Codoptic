import { z } from 'zod';
import { NextResponse } from 'next/server';
import { choosePython } from '@/lib/speech/python';
import { localRunner, localSetupView, planProblem, startLocalSetup } from '@/lib/media/localSetup';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ approve: z.boolean(), approvedBytes: z.number().int().nonnegative().nullable().optional() });

/** GET: what Set up on this Mac would do, the size from Hugging Face, free space, licences, progress. Nothing is installed here. */
export async function GET() {
  const python = await choosePython();
  if (!python) return NextResponse.json({ error: { code: 'no_python', message: 'No Python was found. Install Python 3.12 with brew install python@3.12, then try again.' } }, { status: 409 });
  const view = await localSetupView({ python });
  return NextResponse.json({ ...view, problem: planProblem(view), runner: localRunner().status() });
}

/**
 * POST {approve: true, approvedBytes}: starts the set up the person read in the plan. The size they read must still be the size
 * now; without approve nothing is looked up or started.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: { code: 'bad_request', message: 'Say yes to start the set up.' } }, { status: 400 });
  if (!parsed.data.approve) return NextResponse.json({ started: false });
  const python = await choosePython();
  if (!python) return NextResponse.json({ error: { code: 'no_python', message: 'No Python was found.' } }, { status: 409 });
  const result = await startLocalSetup({ python, approved: true, approvedBytes: parsed.data.approvedBytes ?? undefined });
  if (!result.started && result.why) return NextResponse.json({ started: false, error: { code: 'not_ready', message: result.why } }, { status: 409 });
  return NextResponse.json({ started: result.started });
}
