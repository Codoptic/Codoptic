import { z } from 'zod';
import type { ProviderSession } from '@/lib/agent/providers';
import { FREE_ROUTER_PREFERRED_MODEL } from '@/lib/agent/providers/freerouter';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { clientMessage } from '@/lib/code-space/runtime/publicErrors';
import { resolveProviderCredentials } from '@/lib/code-space/runtime/run/shared';
import type { ResearchRecord } from './types';

/** The model a follow-up runs on, given the same way a run is given its model. Keys are resolved, never echoed back. */
export const SessionBody = z.object({
  providerId: ProviderIdSchema.optional(),
  model: z.string().max(200).optional(),
  apiKey: z.string().max(1000).optional(),
  endpoint: z.string().max(500).optional(),
});

export type SessionInput = z.infer<typeof SessionBody>;

export async function sessionFromBody(body: SessionInput): Promise<{ ok: true; session: ProviderSession } | { ok: false; error: string }> {
  const providerId = body.providerId ?? 'freerouter';
  let credentials: { apiKey: string; endpoint?: string };
  try {
    credentials = await resolveProviderCredentials(process.cwd(), { providerId, apiKey: body.apiKey ?? '', endpoint: body.endpoint });
  } catch (error) {
    return { ok: false, error: clientMessage(error) };
  }
  if (!credentials.apiKey && providerId !== 'local') return { ok: false, error: `No API key is set for ${providerId}, so the research cannot run.` };
  return { ok: true, session: { id: providerId, model: body.model || FREE_ROUTER_PREFERRED_MODEL, endpoint: credentials.endpoint, apiKey: credentials.apiKey } };
}

/** The model a stored report ran on, with the key this Mac holds for it now. */
export async function sessionFor(record: Pick<ResearchRecord, 'ranOn'>): ReturnType<typeof sessionFromBody> {
  const providerId = ProviderIdSchema.safeParse(record.ranOn?.providerId);
  return sessionFromBody(providerId.success ? { providerId: providerId.data, model: record.ranOn?.model } : {});
}
