import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';
import { RemoteProviderIdSchema } from '@/lib/agent/providers/schema';
import { validateWithRetry, resolveProviderApiKey, providerKeyHint, resolveProviderEndpoint } from '@/lib/agent/providers';
import { tryRepair } from '@/lib/agent/planning/repair';
import { makeSseStream } from '@/lib/util/stream';
import { methodNotAllowedResponse } from '@/lib/util/http';
import { validateRenderableDsl } from '@/lib/agent/planning/pipeline';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  provider: RemoteProviderIdSchema,
  model: z.string(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
  dsl: z.string().min(1),
});

const notAllowed = () =>
  methodNotAllowedResponse('POST with provider, model, and dsl is required.', ['POST']);

export function GET() {
  return notAllowed();
}

export function HEAD() {
  return notAllowed();
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: requestProblem(parsed.error) }), { status: 400 });
  }

  const cfg = parsed.data;
  const apiKey = resolveProviderApiKey(cfg.provider, cfg.apiKey);
  if (!apiKey) {
    return new Response(
      JSON.stringify({
        error: `No API key found for ${cfg.provider}. Set ${providerKeyHint(cfg.provider)} in .env.local or enter a key in the UI.`,
      }),
      { status: 400 },
    );
  }
  const endpointCheck = resolveProviderEndpoint(cfg.provider, cfg.endpoint, cfg.apiKey);
  if (!endpointCheck.ok) {
    return new Response(JSON.stringify({ error: endpointCheck.error }), { status: 400 });
  }
  const endpoint = endpointCheck.endpoint;

  const session = { id: cfg.provider, model: cfg.model, apiKey, endpoint };
  const { stream, send, close } = makeSseStream();
  const ac = new AbortController();
  req.signal.addEventListener('abort', () => ac.abort());

  (async () => {
    try {
      send({ type: 'stage', stage: 'validate', status: 'start', message: 'Checking provider credentials…' });
      const v = await validateWithRetry(session, { signal: ac.signal });
      if (!v.ok) {
        send({ type: 'error', stage: 'validate', message: v.error ?? 'Provider validation failed' });
        send({ type: 'done' });
        return;
      }
      send({ type: 'stage', stage: 'validate', status: 'done', message: 'Provider ready' });

      send({ type: 'stage', stage: 'repair', status: 'start', message: 'Analysing and repairing diagram…' });
      const result = await tryRepair(session, cfg.dsl, {
        maxAttempts: 3,
        signal: ac.signal,
        onRetry: (notice) =>
          send({ type: 'retry', stage: 'repair', attempt: notice.attempt, delayMs: notice.delayMs, reason: notice.reason }),
      });
      send({
        type: 'stage',
        stage: 'repair',
        status: 'done',
        message: result.errors === 0 ? 'All errors resolved' : `${result.errors} error(s) remain`,
      });

      const finalError = validateRenderableDsl(result.dsl);
      if (finalError) {
        // Keep the user's diagram rather than replacing it with another broken one.
        send({ type: 'error', stage: 'repair', message: finalError });
        send({ type: 'done' });
        return;
      }
      send({ type: 'result', dsl: result.dsl });
      send({ type: 'done' });
    } catch (err) {
      send({ type: 'error', stage: 'pipeline', message: clientMessage(err) });
      send({ type: 'done' });
    } finally {
      close();
    }
  })();

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
