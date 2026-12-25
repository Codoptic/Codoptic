import { NextRequest } from 'next/server';
import { z } from 'zod';
import { detectServers } from '@/lib/local-models/probe';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const BodySchema = z.object({ baseUrl: z.string().max(500).optional().default('') });

/** Look for local model servers: the default ports, the configured address and the one typed. No key is sent. */
export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = BodySchema.safeParse(read.value);
  if (!body.success) return Response.json({ ok: false, error: requestProblem(body.error) }, { status: 400 });
  const extra = [body.data.baseUrl, process.env.LOCAL_LLM_BASE_URL ?? ''].filter((url) => url && checkOutboundModelUrl(url).ok);
  return Response.json({ ok: true, servers: await detectServers(extra, { signal: req.signal }) });
}
