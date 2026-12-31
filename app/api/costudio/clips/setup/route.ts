import { NextResponse } from 'next/server';
import { choosePython } from '@/lib/speech/python';
import { clipSetupGet, clipSetupStart } from '@/lib/costudio/clips/setup';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET: what "Make a real clip" needs on this Mac: the plan, the sizes, the state. Nothing is installed here. */
export async function GET() {
  const python = await choosePython();
  const out = await clipSetupGet({ python });
  return NextResponse.json(out.body, { status: out.status });
}

/** POST {yes: true}: starts the set up, or carries on from the step that was not finished. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const python = await choosePython();
  const out = await clipSetupStart(read.value ?? {}, { python });
  return NextResponse.json(out.body, { status: out.status });
}
