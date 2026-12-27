import { z } from 'zod';
import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { followUpRefusal, startFollowUp } from '@/lib/research/followUp';
import { sessionFor } from '@/lib/research/session';
import { loadRecord } from '@/lib/research/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ requestId: z.string().min(8).max(64), question: z.string().trim().min(1).max(2000) });

/** Asks a follow-up to a finished report from the phone. It runs on the model the report ran on, as a resume does. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const id = decodeURIComponent((await params).id);
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Write a question first.' }, { status: 400 });
  const record = await loadRecord(id).catch(() => null);
  if (!record) return Response.json({ ok: false, code: 'missing', said: 'That report is no longer on this Mac.' }, { status: 404 });
  const refused = followUpRefusal(record);
  if (refused) return Response.json({ ok: false, code: 'not_possible', said: refused }, { status: 409 });
  const session = await sessionFor(record);
  if (!session.ok) return Response.json({ ok: false, code: 'not_possible', said: session.error }, { status: 400 });
  let started: string | undefined;
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, async () => {
    const begun = startFollowUp(record, parsed.data.question, session.session);
    if (!begun.ok) return { ok: false, code: 'not_possible', said: begun.error };
    started = begun.handle.id;
    await begun.handle.saved.catch(() => undefined);
    return { ok: true, said: 'Asked. The follow-up is being researched on your Mac.' };
  });
  return Response.json({ ...result, ...(started ? { id: started } : {}) }, { status: result.ok ? 202 : 409 });
}
