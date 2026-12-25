import { NextRequest } from 'next/server';
import { z } from 'zod';
import { LocalAuthError, inspectServer } from '@/lib/local-models/probe';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { checkOutboundModelTarget } from '@/lib/security/outboundUrl';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const BodySchema = z.object({
  baseUrl: z.string().min(1).max(500),
  apiKey: z.string().max(1_000).optional().default(''),
});

/** Ask one server what it is and which models it serves. */
export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = BodySchema.safeParse(read.value);
  if (!body.success) return Response.json({ ok: false, error: requestProblem(body.error) }, { status: 400 });

  const { baseUrl, apiKey } = body.data;
  const checked = await checkOutboundModelTarget(baseUrl);
  if (!checked.ok) return Response.json({ ok: false, error: checked.error }, { status: 400 });

  try {
    const server = await inspectServer(baseUrl, { apiKey: apiKey || undefined, signal: req.signal });
    if (!server) return Response.json({ ok: false, error: 'No model server answered at this address. Check that it is running and the port is right.' });
    return Response.json({ ok: true, server, models: server.models.map((model) => model.id) });
  } catch (error) {
    const message = error instanceof LocalAuthError ? error.message : 'The server could not be checked.';
    return Response.json({ ok: false, error: message });
  }
}
