import { z } from 'zod';
import { NextResponse } from 'next/server';
import { choosePython } from '@/lib/speech/python';
import { localSetupView, startLocalSetup } from '@/lib/media/localSetup';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ approve: z.boolean() });

/** GET: what Set up on this Mac would do, its licences and size. Nothing is installed or fetched here. */
export async function GET() {
  const python = await choosePython();
  if (!python) return NextResponse.json({ error: { code: 'no_python', message: 'No Python 3.9 or newer was found. Install Python 3.12 with brew install python@3.12, then try again.' } }, { status: 409 });
  return NextResponse.json(localSetupView({ python }));
}

/** POST {approve: true}: starts the set up the person read in the plan. Without approve, nothing starts. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: { code: 'bad_request', message: 'Say yes to start the set up.' } }, { status: 400 });
  // Without a yes nothing is looked up or started, whatever Python is on this Mac.
  if (!parsed.data.approve) return NextResponse.json({ started: false });
  const python = await choosePython();
  if (!python) return NextResponse.json({ error: { code: 'no_python', message: 'No Python 3.9 or newer was found.' } }, { status: 409 });
  const result = await startLocalSetup({ python, approved: true });
  return NextResponse.json({ started: result.started });
}
