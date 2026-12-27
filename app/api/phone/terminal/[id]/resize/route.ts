import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { resizePhoneTerminal, TerminalResize } from '@/lib/remote/terminal';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: Request, context: RouteContext) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const { id } = await context.params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = TerminalResize.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: { message: 'That size could not be read.' } }, { status: 400 });
  if (!resizePhoneTerminal(caller.phoneId, id, parsed.data.cols, parsed.data.rows)) {
    return Response.json({ error: { message: 'That terminal is no longer open.' } }, { status: 404 });
  }
  return Response.json({ ok: true });
}
