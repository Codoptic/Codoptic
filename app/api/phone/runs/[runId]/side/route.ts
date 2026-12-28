import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { encodeSideEvent, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { getLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { loadSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import { describeProviderFailure } from '@/lib/code-space/runtime/providerFailureText';
import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { createSafeSseWriter, SSE_KEEPALIVE_FRAME, SSE_KEEPALIVE_MS } from '@/lib/code-space/runtime/safeSseWriter';
import {
  acquireSideSlot,
  buildSideMessages,
  buildSideSnapshot,
  SIDE_ANSWER_CHARS,
  SIDE_HISTORY_TURNS,
  SIDE_QUESTION_CHARS,
  sideSnapshotBudget,
  streamSideAnswer,
} from '@/lib/code-space/runtime/sideQuestion';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import type { ChatMessage, ProviderSession } from '@/lib/agent/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  question: z.string().trim().min(1).max(SIDE_QUESTION_CHARS),
  history: z
    .array(z.object({ question: z.string().max(SIDE_QUESTION_CHARS), answer: z.string().max(20_000).transform((text) => text.slice(0, SIDE_ANSWER_CHARS)) }))
    .max(SIDE_HISTORY_TURNS)
    .optional()
    .default([]),
});

/**
 * A side question from the phone, streamed as the desktop streams it. Nothing is written to the run.
 * The phone never sends a provider key: the Mac uses the credentials it already holds.
 */
export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const body = parsed.data;

  let source: 'live' | 'saved';
  let messages: ChatMessage[];
  let root: string;
  let providerId: ProviderSession['id'];
  let model: string;
  let apiKey: string;
  let endpoint: string | undefined;
  const live = getLiveRunThread(runId);
  if (live) {
    source = 'live';
    messages = live.exportThread();
    root = live.root;
    providerId = live.providerId;
    model = live.model;
    apiKey = live.apiKey;
    endpoint = live.endpoint;
  } else {
    const run = await readRunRecord(runId, isLive);
    if (!run) return Response.json({ error: 'That run is no longer in the list.' }, { status: 404 });
    const saved = await loadSessionThread(run.sessionId, run.projectRoot).catch(() => null);
    if (!saved) return Response.json({ error: 'There is no saved conversation for this run yet.' }, { status: 404 });
    source = 'saved';
    messages = saved.messages;
    root = run.projectRoot;
    providerId = 'freerouter';
    model = run.model ?? '';
    apiKey = '';
    endpoint = undefined;
  }

  let credentials: { apiKey: string; endpoint?: string };
  try {
    credentials = await resolveProviderCredentials(root, { providerId, apiKey, endpoint });
  } catch (error) {
    return Response.json({ error: clientMessage(error) }, { status: 400 });
  }
  if (!credentials.apiKey && providerId !== 'local') {
    return Response.json({ error: `No API key is set for ${providerId}, so the side question cannot be answered.` }, { status: 400 });
  }

  const release = acquireSideSlot(runId);
  if (!release) {
    return Response.json({ error: 'This run already has side answers in progress. Wait for one to finish.' }, { status: 429 });
  }

  const snapshot = buildSideSnapshot(messages, sideSnapshotBudget(model));
  const modelMessages = buildSideMessages({ snapshot, history: body.history, question: body.question });
  const session: ProviderSession = { id: providerId, model, endpoint: credentials.endpoint, apiKey: credentials.apiKey || 'local' };
  const controller = new AbortController();
  const abortFromClient = () => controller.abort();
  req.signal.addEventListener('abort', abortFromClient, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      const writer = createSafeSseWriter(streamController, req.signal);
      const send = (event: SideStreamEvent) => writer.write(encodeSideEvent(event));
      send({ type: 'source', source, omittedMessages: snapshot.omittedMessages });
      const keepAlive = setInterval(() => writer.write(SSE_KEEPALIVE_FRAME), SSE_KEEPALIVE_MS);
      streamSideAnswer({
        session,
        messages: modelMessages,
        signal: controller.signal,
        onDelta: (delta) => send({ type: 'delta', delta }),
      })
        .then(() => send({ type: 'done' }))
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          send({ type: 'error', message: describeProviderFailure(clientMessage(error), model) });
        })
        .finally(() => {
          clearInterval(keepAlive);
          req.signal.removeEventListener('abort', abortFromClient);
          release();
          writer.close();
        });
    },
    cancel() {
      controller.abort();
      req.signal.removeEventListener('abort', abortFromClient);
      release();
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' },
  });
}
