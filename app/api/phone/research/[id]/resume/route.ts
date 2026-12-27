import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { liveSearchAndRead, modelFromSession } from '@/lib/research/model';
import { resumeRun } from '@/lib/research/runs';
import { sessionFor } from '@/lib/research/session';
import { loadRecord } from '@/lib/research/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Carries on a stopped report from the phone, on the model it ran on. Finished questions are not researched again. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const id = decodeURIComponent((await params).id);
  const record = await loadRecord(id).catch(() => null);
  if (!record) return Response.json({ error: { message: 'That report is no longer on this Mac.' } }, { status: 404 });
  const session = await sessionFor(record);
  if (!session.ok) return Response.json({ error: { message: session.error } }, { status: 400 });
  const result = await resumeRun(id, { model: modelFromSession(session.session), ...liveSearchAndRead() });
  if (!result.ok) {
    const message = result.reason === 'missing' ? 'That report is no longer on this Mac.' : result.reason === 'complete' ? 'This report is complete.' : 'This report is already being researched.';
    return Response.json({ error: { message } }, { status: result.reason === 'missing' ? 404 : 409 });
  }
  await result.handle.saved.catch(() => undefined);
  return Response.json({ id }, { status: 202 });
}
