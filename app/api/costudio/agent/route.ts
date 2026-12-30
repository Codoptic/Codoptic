import { AgentBody, badRequest, notFound } from '@/lib/costudio/api';
import { filmSystemPrompt } from '@/lib/costudio/agent/system';
import { runFilmTurn, type AgentEvent } from '@/lib/costudio/agent/loop';
import { filmPort, filmStream, shapeFor } from '@/lib/costudio/service';
import { readProject } from '@/lib/costudio/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One agent turn, streamed as lines of JSON: text as it is written, each tool call, the new film's id when one is made, and
 * a final `done`. With no projectId the turn plans a new film from the sentence; with one it changes that film.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = AgentBody.safeParse(read.value);
  if (!parsed.success) return badRequest(parsed.error);
  const body = parsed.data;
  const film = body.projectId ? await readProject(body.projectId) : null;
  if (body.projectId && !film) return notFound();

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentEvent | { type: 'film'; id: string } | { type: 'error'; message: string }) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The client has gone; the signal has already stopped the turn.
        }
      };
      try {
        const model = await filmStream(body);
        if (!model.ok) {
          send({ type: 'done', reason: 'error', text: '', message: model.error });
          return;
        }
        const shape = film ? null : shapeFor(body.message);
        const words = film ? [film.idea, film.purpose, film.audience, body.message].filter(Boolean).join('\n') : body.message;
        const port = filmPort({ projectId: film?.id, words, onCreate: (id) => send({ type: 'film', id }) });
        await runFilmTurn({
          system: filmSystemPrompt(film, shape),
          user: body.message,
          port,
          ctx: { shape, rate: film?.voice.rate ?? 170, request: film ? undefined : body.message },
          stream: model.stream,
          signal: req.signal,
          emit: send,
        });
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
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}
