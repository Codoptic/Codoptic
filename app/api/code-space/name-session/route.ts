import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { makeProvider, resolveProviderApiKey, resolveProviderEndpoint } from '@/lib/agent/providers';
import { getProviderFastModel } from '@/lib/agent/utils/provider-models';

const BodySchema = z.object({
  query: z.string().min(1).max(100),
  providerId: ProviderIdSchema,
  model: z.string().min(1),
  apiKey: z.string().optional().default(''),
  endpoint: z.string().optional(),
  mode: z.enum(['code-space', 'app-planner']).default('code-space'),
});

export async function POST(req: NextRequest) {
  const result = BodySchema.safeParse(await req.json());
  if (!result.success) {
    return Response.json({ error: result.error.message }, { status: 400 });
  }

  const { query, providerId, model, apiKey, endpoint, mode } = result.data;
  const resolvedKey = resolveProviderApiKey(providerId, apiKey);
  const endpointCheck = resolveProviderEndpoint(providerId, endpoint, apiKey);
  if (!endpointCheck.ok) return Response.json({ error: endpointCheck.error }, { status: 400 });

  const maxWords = mode === 'app-planner' ? 2 : 4;
  const namingPrompt = `You are a session title generator.
Given a task description, return ONLY a title of up to ${maxWords} words.
No punctuation. No quotes. Title case.
Examples: "Frontend Chatbox Design", "Fix Auth Bug", "API Rate Limiter"

Task: ${query}`;

  try {
    const provider = makeProvider(providerId, {
      apiKey: resolvedKey,
      endpoint: endpointCheck.endpoint,
    });
    const raw = await provider.chat({
      messages: [{ role: 'user', content: namingPrompt }],
      // Titles are a background job: use the provider's fast model so they never wait behind the main agent.
      model: endpoint ? model : getProviderFastModel(providerId, model),
      maxTokens: 400,
    });
    const name = raw.trim().replace(/^["']|["']$/g, ''); // strip any surrounding quotes
    return Response.json({ name });
  } catch (err) {
    const msg = toPublicError(err, 'The session could not be named.').message;
    return Response.json({ error: msg }, { status: 500 });
  }
}
