import { z } from 'zod';
import { proposeNumberGoal, sessionProposer } from '@/lib/improve/propose';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import type { ProviderId } from '@/lib/agent/providers';

export const runtime = 'nodejs';

const Body = z.object({
  sentence: z.string().min(1).max(2_000),
  providerId: ProviderIdSchema.default('freerouter'),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(500).default(''),
});

/**
 * One sentence from the person becomes one measure card, or nothing: the model decides (lib/improve/propose.ts). Nothing is started
 * here. A model that is down gives no card, so the sentence goes on as an ordinary message.
 */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ card: null }, { status: 400 });
  const { sentence, providerId, model, apiKey } = parsed.data;
  const session = { id: providerId as ProviderId, model, apiKey };
  const ask = sessionProposer(session, req.signal);
  let unreachable = false;
  const card = await proposeNumberGoal(sentence, async (system, content) => {
    try {
      return await ask(system, content);
    } catch (error) {
      unreachable = true;
      throw error;
    }
  });
  return Response.json({ card, ...(unreachable ? { unreachable: true } : {}) });
}
