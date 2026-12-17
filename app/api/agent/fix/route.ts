import { z } from 'zod';
import { ProviderIdSchema, RemoteProviderIdSchema } from '@/lib/agent/providers/schema';
import { runFix } from '@/lib/agent/planning/fixPipeline';
import { makeSseStream } from '@/lib/util/stream';
import { methodNotAllowedResponse } from '@/lib/util/http';
import { resolveProviderApiKey, providerKeyHint } from '@/lib/agent/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  provider: RemoteProviderIdSchema,
  model: z.string(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
  dsl: z.string().min(1),
  changeDescription: z.string().min(4),
  intentSummary: z.string().optional(),
  answers: z
    .array(
      z.object({
        question_id: z.string(),
        question: z.string(),
        selected_options: z.array(z.string()),
        custom_text: z.string().optional(),
      }),
    )
    .max(20)
    .default([]),
});

const notAllowed = () =>
  methodNotAllowedResponse(
    'POST with provider, model, dsl, and changeDescription is required to stream the fix pipeline.',
    ['POST'],
  );

export function GET() {
  return notAllowed();
}

export function HEAD() {
  return notAllowed();
}

export async function POST(req: Request) {
  const json = await req.json().catch(() => ({}));
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: parsed.error.message }), { status: 400 });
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

  const endpoint =
    cfg.endpoint?.trim() ||
    (cfg.provider === 'foundry'
      ? process.env.FOUNDRY_ENDPOINT
      : cfg.provider === 'grok'
      ? process.env.GROK_API_BASE
      : cfg.provider === 'deepseek'
      ? process.env.DEEPSEEK_ENDPOINT
      : cfg.provider === 'nvidia'
      ? process.env.NVIDIA_ENDPOINT
      : cfg.provider === 'openrouter'
      ? process.env.OPENROUTER_ENDPOINT
      : cfg.provider === 'mistral'
      ? process.env.MISTRAL_ENDPOINT
      : undefined);

  const { stream, send, close } = makeSseStream();
  const ac = new AbortController();
  req.signal.addEventListener('abort', () => ac.abort());

  runFix(
    {
      session: { id: cfg.provider, model: cfg.model, apiKey, endpoint },
      dsl: cfg.dsl,
      changeDescription: cfg.changeDescription,
      intentSummary: cfg.intentSummary,
      answers: cfg.answers,
      signal: ac.signal,
    },
    send,
  )
    .catch((err) => {
      send({ type: 'error', stage: 'pipeline', message: err instanceof Error ? err.message : String(err) });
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
