import { z } from 'zod';
import { SessionBody } from '@/lib/research/session';
import { runAgentTurn } from '@/lib/codesign/agent/run';
import type { AgentEvent } from '@/lib/codesign/agent/loop';
import { DESIGN_ID } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TurnBody = SessionBody.extend({
  message: z.string().min(1).max(4000),
  boardId: z.string().max(64).optional(),
  selectedId: z.string().max(64).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(12).optional(),
  lastSeenRevision: z.number().int().min(0).optional(),
}).strict();

type Params = { params: Promise<{ id: string }> };

/**
 * One conversation turn. The answer is a stream of lines of JSON: text as it is written, each tool call, and a final `done`.
 * Stop is the client closing the request: its signal stops the model call and the loop returns at once.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return Response.json({ error: 'There is no such design.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = TurnBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'The message is missing or too long.' }, { status: 400 });

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentEvent | { type: 'error'; message: string }) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The client has gone; the signal below has already stopped the turn.
        }
      };
      try {
        const outcome = await runAgentTurn(id, parsed.data, send, req.signal);
        if (outcome.message) send({ type: 'error', message: outcome.message });
      } catch {
        send({ type: 'error', message: 'The agent stopped unexpectedly. Nothing from this turn was saved unless you see a change above.' });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      }
    },
  });
  return new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
