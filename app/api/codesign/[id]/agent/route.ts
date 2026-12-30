import { z } from 'zod';
import { SessionBody } from '@/lib/research/session';
import { runTurnWithRepair } from '@/lib/codesign/agent/repair';
import { undoFromChat } from '@/lib/codesign/agent/undo';
import { pictureMaker } from '@/lib/codesign/agent/pictures';
import { MAX_ATTACHMENTS } from '@/lib/codesign/agent/attachments';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { readMediaSettings } from '@/lib/media/settings';
import { JobStore } from '@/lib/media/store';
import type { MediaProvider } from '@/lib/media/types';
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
  /** The kind chosen when the design was started, in words (such as "Web page"). The agent run may use it. */
  kind: z.string().max(40).optional(),
  /** Reference pictures or text files the person attached. Checked again by the agent run. */
  attachments: z.array(z.object({ name: z.string().max(200), data: z.string().max(BODY_LIMITS.agentRun) })).max(MAX_ATTACHMENTS).optional(),
}).strict();

type Params = { params: Promise<{ id: string }> };

/**
 * One conversation turn. The answer is a stream of lines of JSON: text as it is written, each tool call, and a final `done`.
 * Stop is the client closing the request: its signal stops the model call and the loop returns at once.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return Response.json({ error: 'There is no such design.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_LIMITS.agentRun);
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
        // "Undo that" is answered without a model, through the same undo as the button.
        const undo = await undoFromChat(id, parsed.data.message);
        if (undo) {
          send({ type: 'text', delta: undo.text });
          send({ type: 'done', reason: 'answered', text: undo.text, ...(undo.ok ? {} : { message: undo.text }) });
          return;
        }
        const { turn: outcome } = await runTurnWithRepair(id, parsed.data, send, req.signal, await pictureDeps(id));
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

/**
 * The picture maker for a turn: lib/media decides the route, and a paid one only waits for the person to approve it.
 * Keys come from the same credentials Tic and Code use; the local runner address comes from the media settings.
 */
async function pictureDeps(designId: string) {
  const settings = await readMediaSettings();
  const store = new JobStore();
  return pictureMaker(designId, 'code', {
    store,
    keyOf: (provider: MediaProvider) => resolveProviderApiKey(provider),
    baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? settings.localEndpoint ?? '' : ''),
    availability: { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: settings.localEndpoint ?? '' },
    monthlyPaidCapUsd: settings.monthlyPaidCapUsd,
  });
}
