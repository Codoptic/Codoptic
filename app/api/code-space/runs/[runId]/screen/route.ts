import { NextResponse } from 'next/server';
import { screenStream } from '@/lib/live-view/stream';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { checkApprovalAuthority } from '@/lib/security/approvalAuthority';
import { carryOut, ScreenAct } from '@/lib/live-view/act';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Pictures of the person's own browser: only the page itself may watch, not something that merely holds the API token. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const allowed = checkApprovalAuthority({ cookie: req.headers.get('cookie'), secFetchSite: req.headers.get('sec-fetch-site') });
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });
  return screenStream(decodeURIComponent((await params).runId), req.signal);
}

export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = ScreenAct.safeParse(read.value);
  // The reason leaves out what was sent, which can be something private the person typed.
  if (!parsed.success) return NextResponse.json({ error: 'That is not something the screen can do.' }, { status: 400 });
  return carryOut(decodeURIComponent((await params).runId), parsed.data);
}
