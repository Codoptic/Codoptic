import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { RemoteProviderIdSchema } from '@/lib/agent/providers/schema';
import { makeProvider, resolveProviderApiKey, providerKeyHint, resolveProviderEndpoint } from '@/lib/agent/providers';
import { methodNotAllowedResponse } from '@/lib/util/http';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const Body = z.object({
  provider: RemoteProviderIdSchema,
  model: z.string(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
});

const validateMethodNotAllowed = () =>
  methodNotAllowedResponse('POST with provider, model, and creds is required for validation.', ['POST']);

// Motivation vs Logic: keep the validation contract explicit so callers don't land on Next's default 404 page.
export function GET() {
  return validateMethodNotAllowed();
}

export function HEAD() {
  return validateMethodNotAllowed();
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: requestProblem(parsed.error) }, { status: 400 });
  }
  const cfg = parsed.data;
  const apiKey = resolveProviderApiKey(cfg.provider, cfg.apiKey);
  if (!apiKey) {
    return NextResponse.json({
      ok: false,
      error: `No API key. Set ${providerKeyHint(cfg.provider)} or enter one in the UI.`,
    });
  }
  try {
    const endpointCheck = resolveProviderEndpoint(cfg.provider, cfg.endpoint, cfg.apiKey);
    if (!endpointCheck.ok) return NextResponse.json({ ok: false, error: endpointCheck.error });
    const endpoint = endpointCheck.endpoint;
    const provider = makeProvider(cfg.provider, {
      apiKey,
      endpoint,
    });
    const result = await provider.validate(cfg.model);
    return NextResponse.json(result);
  } catch (err) {
    const msg = clientMessage(err);
    return NextResponse.json({ ok: false, error: msg });
  }
}
