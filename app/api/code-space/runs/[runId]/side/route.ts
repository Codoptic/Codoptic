import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { encodeSideEvent, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { getLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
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
import type { ChatMessage, ProviderSession } from '@/lib/agent/providers';

export const runtime = 'nodejs';

const Body = z.object({
  question: z.string().trim().min(1).max(SIDE_QUESTION_CHARS),
  history: z
    .array(z.object({ question: z.string().max(SIDE_QUESTION_CHARS), answer: z.string().max(20_000).transform((text) => text.slice(0, SIDE_ANSWER_CHARS)) }))
    .max(SIDE_HISTORY_TURNS)
    .optional()
    .default([]),
  /** Needed only once the run has ended: the saved conversation is found by session and project. */
  sessionId: z.string().min(1).max(200).optional(),
  projectRoot: z.string().min(1).max(1_000).optional(),
  providerId: ProviderIdSchema.optional(),
  model: z.string().max(200).optional().default(''),
  apiKey: z.string().max(1_000).optional().default(''),
  endpoint: z.string().max(500).optional(),
});

/**
 * Answers one side question about a run, streamed as SSE frames. The answer is read from a copy of the run's conversation
 * (live, or the saved conversation once the run has ended). Nothing is written to the run: no message, no steering, no run
 * slot, no spend. Closing the page aborts the model call.
 */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const { runId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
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
    if (!body.sessionId || !body.projectRoot) {
      return NextResponse.json({ error: 'This run is not active, and its conversation was not named, so the question cannot be answered.' }, { status: 404 });
    }
    const guarded = guardPath(body.projectRoot);
    if (!guarded.ok) return NextResponse.json({ error: guarded.reason }, { status: 400 });
    const active = new Set(listActiveRuns().map((item) => item.runId));
    const run = await readRunRecord(runId, (id) => active.has(id));
    if (!run || run.sessionId !== body.sessionId) {
      return NextResponse.json({ error: 'That run is not known for this conversation.' }, { status: 404 });
    }
    const saved = await loadSessionThread(body.sessionId, guarded.resolved).catch(() => null);
    if (!saved) return NextResponse.json({ error: 'There is no saved conversation for this run yet.' }, { status: 404 });
    source = 'saved';
    messages = saved.messages;
    root = guarded.resolved;
    providerId = body.providerId ?? 'freerouter';
    model = body.model;
    apiKey = body.apiKey;
    endpoint = body.endpoint;
  }

  let credentials: { apiKey: string; endpoint?: string };
  try {
    credentials = await resolveProviderCredentials(root, { providerId, apiKey, endpoint });
  } catch (error) {
    return NextResponse.json({ error: clientMessage(error) }, { status: 400 });
  }
  if (!credentials.apiKey && providerId !== 'local') {
    return NextResponse.json({ error: `No API key is set for ${providerId}, so the side question cannot be answered.` }, { status: 400 });
  }

  const release = acquireSideSlot(runId);
  if (!release) {
    return NextResponse.json({ error: 'This run already has side answers in progress. Wait for one to finish.' }, { status: 429 });
  }

  const snapshot = buildSideSnapshot(messages, sideSnapshotBudget(model));
  const modelMessages = buildSideMessages({ snapshot, history: body.history, question: body.question });
  const session: ProviderSession = { id: providerId, model, endpoint: credentials.endpoint, apiKey: credentials.apiKey || 'local' };
  // The model call stops when the page goes away (the request aborts) or the stream is cancelled.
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
          // clientMessage keeps the provider's words but drops secrets and this server's file paths.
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
