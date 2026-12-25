import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';
import { RemoteProviderIdSchema } from '@/lib/agent/providers/schema';
import { runFixClarify } from '@/lib/agent/planning/fixPipeline';
import { makeSseStream } from '@/lib/util/stream';
import { methodNotAllowedResponse } from '@/lib/util/http';
import { resolveProviderApiKey, providerKeyHint, resolveProviderEndpoint } from '@/lib/agent/providers';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  provider: RemoteProviderIdSchema,
  model: z.string(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
  dsl: z.string().min(1),
  changeDescription: z.string().min(4),
});

const notAllowed = () =>
  methodNotAllowedResponse(
    'POST with provider, model, dsl, and changeDescription is required to stream fix-clarifying questions.',
    ['POST'],
  );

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

  const { stream, send, close } = makeSseStream();
  const ac = new AbortController();
  req.signal.addEventListener('abort', () => ac.abort());

  runFixClarify(
    {
      session: { id: cfg.provider, model: cfg.model, apiKey, endpoint },
      dsl: cfg.dsl,
      changeDescription: cfg.changeDescription,
      signal: ac.signal,
    },
    send,
  )
    .catch((err) => {
      send({ type: 'error', stage: 'pipeline', message: clientMessage(err) });
      send({ type: 'done' });
    })
    .finally(() => close());

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
