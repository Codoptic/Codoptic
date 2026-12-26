import { z } from 'zod';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { cancelWake, wakeNow } from '@/lib/code-space/runtime/wakes/dispatcher';
import { listWakes, loadWake, wakeView } from '@/lib/code-space/runtime/wakes/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const WakeActionSchema = z.object({ sessionId: z.string().min(1).max(200), do: z.enum(['wake', 'cancel']) }).strict();

/** The conversations that wait for a time or an event, or the one asked for. */
export async function GET(req: Request) {
  const session = new URL(req.url).searchParams.get('session');
  if (session) {
    const wake = await loadWake(session);
    return Response.json({ wakes: wake ? [wakeView(wake)] : [] });
  }
  return Response.json({ wakes: (await listWakes()).sort((a, b) => a.dueAt - b.dueAt).map(wakeView) });
}

/** Wakes a conversation now, or calls its wait off. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = WakeActionSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Say which conversation, and whether to wake it or call the wait off.' }, { status: 400 });
  const { sessionId } = parsed.data;
  if (parsed.data.do === 'cancel') return (await cancelWake(sessionId)) ? Response.json({ said: 'It stays asleep. Write a message to go on.' }) : Response.json({ error: 'It was no longer waiting.' }, { status: 409 });
  if (!(await wakeNow(sessionId))) return Response.json({ error: 'It was no longer waiting.' }, { status: 409 });
  return (await loadWake(sessionId))
    ? Response.json({ error: 'It could not start yet: another run is working in this project. It tries again by itself.' }, { status: 409 })
    : Response.json({ said: 'It is awake.' });
}
