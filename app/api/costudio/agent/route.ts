import { AgentBody, badRequest, notFound } from '@/lib/costudio/api';
import { filmSystemPrompt } from '@/lib/costudio/agent/system';
import { runFilmTurn, type AgentEvent } from '@/lib/costudio/agent/loop';
import { beginTurn, filmPort, filmStream, shapeFor } from '@/lib/costudio/service';
import { createProject, readProject } from '@/lib/costudio/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One agent turn, streamed as lines of JSON: the new film's id first when the turn makes one, then text as it is written, each
 * tool call, and a final `done`. With no projectId the turn makes a film from the sentence, with the length and shapes chosen on
 * the start page; with one it changes that film. Only one turn runs on a film at a time.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = AgentBody.safeParse(read.value);
  if (!parsed.success) return badRequest(parsed.error);
  const body = parsed.data;
  if (body.projectId && !(await readProject(body.projectId))) return notFound();

  // The model is checked before anything is made, so a missing model leaves no empty film behind.
  const model = await filmStream(body);
  if (!model.ok) {
    const line = JSON.stringify({ type: 'error', code: 'no_model', message: `${model.error} Set up a model in Settings, then send this again.` });
    return new Response(`${line}\n`, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
  }

  const release = body.projectId ? beginTurn(body.projectId) : () => undefined;
  if (!release) {
    const line = JSON.stringify({ type: 'error', code: 'busy', message: 'The agent is already working on this film. Wait for it to finish, or press Stop.' });
    return new Response(`${line}\n`, { status: 409, headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
  }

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
        const film = body.projectId
          ? await readProject(body.projectId)
          : await createProject({ idea: body.message, formats: body.formats, targetSeconds: body.seconds });
        if (!film) {
          send({ type: 'error', message: 'There is no such film.' });
          return;
        }
        if (!body.projectId) send({ type: 'film', id: film.id });
        const shape = body.projectId ? null : shapeFor(body.message, body.seconds);
        const words = [film.idea, film.purpose, film.audience, body.message].filter(Boolean).join('\n');
        const port = filmPort({ projectId: film.id, words });
        await runFilmTurn({
          system: filmSystemPrompt(film, shape),
          user: body.message,
          port,
          ctx: { shape, rate: film.voice.rate ?? 170, request: body.projectId ? undefined : body.message },
          stream: model.stream,
          signal: req.signal,
          emit: send,
        });
      } catch {
        send({ type: 'error', message: 'The agent stopped unexpectedly. Nothing from this turn was saved unless you see a change above.' });
      } finally {
        release();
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
