import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { makeProvider, resolveProviderApiKey, resolveProviderEndpoint } from '@/lib/agent/providers';
import { getProviderFastModel } from '@/lib/agent/utils/provider-models';
import { extractFallbackName } from '@/lib/code-space/sessionNaming';

const BodySchema = z.object({
  query: z.string().min(1).max(100),
  providerId: ProviderIdSchema,
  model: z.string().min(1),
  apiKey: z.string().optional().default(''),
  endpoint: z.string().optional(),
  mode: z.enum(['code-space', 'app-planner']).default('code-space'),
});

/** Longer than this is a sentence, not a title. */
const TITLE_MOST = 60;

export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  if (read.value === null) return Response.json({ error: 'The request body is not valid JSON.' }, { status: 400 });
  const result = BodySchema.safeParse(read.value);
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

  const provider = makeProvider(providerId, {
    apiKey: resolvedKey,
    endpoint: endpointCheck.endpoint,
  });
  // Titles are a background job: the provider's fast model first so they never wait behind the main agent. An upstream that rejects that
  // model (QA pass 3 QA-09) gets the run's own model, and when nothing can name the session the title is made from the request itself.
  // A title is never worth an error response.
  const fast = endpoint ? model : getProviderFastModel(providerId, model);
  const candidates = fast === model ? [model] : [fast, model];
  for (const candidate of candidates) {
    try {
      const raw = await provider.chat({ messages: [{ role: 'user', content: namingPrompt }], model: candidate, maxTokens: 400 });
      const name = raw.trim().replace(/^["']|["']$/g, ''); // strip any surrounding quotes
      // A model that answers the task, or asks about it, has not named it.
      if (name && !name.includes('\n') && name.length <= TITLE_MOST && !name.endsWith('?')) return Response.json({ name });
    } catch (err) {
      console.warn(`[name-session] ${candidate} could not name the session: ${toPublicError(err, 'The session could not be named.').message}`);
    }
  }
  return Response.json({ name: extractFallbackName(query, maxWords), fallback: true });
}
