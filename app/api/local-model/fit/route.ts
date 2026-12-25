import { NextRequest } from 'next/server';
import { z } from 'zod';
import { suggestModels } from '@/lib/local-models/fit';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const BodySchema = z.object({
  runtime: z.enum(['ollama', 'lmstudio', 'llamacpp', 'vllm', 'sglang', 'mlx', 'jan', 'localai', 'openai-compatible']).default('ollama'),
});

export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = BodySchema.safeParse(read.value);
  if (!body.success) return Response.json({ ok: false, error: requestProblem(body.error) }, { status: 400 });
  return Response.json(await suggestModels(body.data.runtime));
}
