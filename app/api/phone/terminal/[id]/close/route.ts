import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { closePhoneTerminal, TerminalClose } from '@/lib/remote/terminal';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Closes one of this phone's terminals. The shell is stopped. */
export async function POST(req: Request, context: RouteContext) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const { id } = await context.params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = TerminalClose.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Say which terminal to close.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, async () => closePhoneTerminal(caller.phoneId, id));
  return Response.json(result, { status: result.ok ? 200 : 404 });
}
