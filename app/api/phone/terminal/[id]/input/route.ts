import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { sendPhoneInput, TERMINAL_BODY_BYTES, TerminalInput } from '@/lib/remote/terminal';
import { readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Typing, sent in order by number. A number already applied is not written again. */
export async function POST(req: Request, context: RouteContext) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const { id } = await context.params;
  const read = await readJsonBody(req, TERMINAL_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = TerminalInput.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: { message: 'That typing could not be read.' } }, { status: 400 });
  const outcome = sendPhoneInput(caller.phoneId, id, parsed.data.seq, parsed.data.data);
  if (outcome.status !== 200) return Response.json({ error: { message: outcome.said }, ...('expected' in outcome ? { expected: outcome.expected } : {}) }, { status: outcome.status });
  return Response.json({ ok: true, seq: outcome.seq });
}
