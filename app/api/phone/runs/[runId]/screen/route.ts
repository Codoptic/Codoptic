import { carryOut, ScreenAct } from '@/lib/live-view/act';
import { screenStream } from '@/lib/live-view/stream';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Fewer pictures than on the Mac: they cross the tunnel, often on a mobile line. */
const EVERY_MS = 300;

/** The live view on the phone. A signed-in phone may take over as well, but not bring windows forward on the Mac. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  return screenStream(decodeURIComponent((await params).runId), req.signal, EVERY_MS);
}

export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = ScreenAct.safeParse(read.value);
  if (!parsed.success || parsed.data.do === 'reveal') return Response.json({ error: { code: 'bad_request', message: 'That is not something the phone can do.' } }, { status: 400 });
  return carryOut(decodeURIComponent((await params).runId), parsed.data);
}
