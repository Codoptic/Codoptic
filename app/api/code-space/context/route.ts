import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { ALREADY_SHORT, askToCompact, compactSavedThread, contextUse, takeCompactRequest, type CompactCut } from '@/lib/code-space/runtime/contextControl';
import { SHORTEST_COMPACTED } from '@/lib/code-space/runtime/compactionEngine';
import { getLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { loadSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  action: z.enum(['show', 'compact']),
  sessionId: z.string().min(1).max(200),
  projectRoot: z.string().min(1).max(4_096),
  runId: z.string().max(80).optional(),
  focus: z.string().trim().max(2_000).optional(),
  cut: z.object({ side: z.enum(['upTo', 'from']), role: z.enum(['user', 'assistant']), text: z.string().min(1).max(20_000) }).optional(),
  providerId: ProviderIdSchema.optional(),
  model: z.string().max(200).optional().default(''),
  apiKey: z.string().max(1_000).optional().default(''),
  endpoint: z.string().max(500).optional(),
});

/** `show`: how full the conversation is. `compact`: shorten it now, or at the agent's next step while it works. */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const body = parsed.data;
  const guarded = guardPath(body.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason }, { status: 400 });
  const live = body.runId ? getLiveRunThread(body.runId) : undefined;
  const running = live?.sessionId === body.sessionId ? live : undefined;

  if (body.action === 'show') {
    const messages = running?.exportThread() ?? (await loadSessionThread(body.sessionId, guarded.resolved))?.messages;
    return messages ? Response.json(contextUse(messages, running?.model ?? body.model)) : Response.json({ error: 'This conversation has nothing in it yet.' }, { status: 404 });
  }
  if (running) {
    if (body.cut) return Response.json({ error: 'Stop the agent first, then shorten from a message.' }, { status: 409 });
    // Too few messages for the loop to fold: say so rather than promise it.
    if (running.exportThread().length < SHORTEST_COMPACTED) return Response.json({ error: ALREADY_SHORT }, { status: 409 });
    askToCompact(running.sessionId, body.focus);
    return Response.json({ later: true });
  }
  const isBusy = () => listActiveRuns().some((run) => run.runId === body.runId);
  if (isBusy()) return Response.json({ error: 'The agent is just starting or finishing. Try again in a moment.' }, { status: 409 });
  takeCompactRequest(body.sessionId);
  const providerId = body.providerId ?? 'freerouter';
  try {
    const credentials = await resolveProviderCredentials(guarded.resolved, { providerId, apiKey: body.apiKey, endpoint: body.endpoint });
    const outcome = await compactSavedThread({
      sessionId: body.sessionId,
      root: guarded.resolved,
      focus: body.focus,
      cut: body.cut as CompactCut | undefined,
      session: { id: providerId, model: body.model, endpoint: credentials.endpoint, apiKey: credentials.apiKey || 'local' },
      isBusy,
      signal: req.signal,
    });
    return outcome.ok ? Response.json(outcome) : Response.json({ error: outcome.reason }, { status: 409 });
  } catch (error) {
    return Response.json({ error: clientMessage(error) }, { status: 400 });
  }
}
