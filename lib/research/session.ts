import { z } from 'zod';
import type { ProviderSession } from '@/lib/agent/providers';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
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
  // The provider's own default, as a run gets it. For FreeRouter that is an alias with a ladder of models behind it: one exact
  // model named here failed every follow-up once it left the gateway (404, 31 Dec 2026).
  const model = body.model || getProviderDefaultModel(providerId);
  if (!model) return { ok: false, error: `No model is chosen for ${providerId}. Pick one in Settings, then try again.` };
  return { ok: true, session: { id: providerId, model, endpoint: credentials.endpoint, apiKey: credentials.apiKey } };
}

/** The model a stored report ran on, with the key this Mac holds for it now. */
export async function sessionFor(record: Pick<ResearchRecord, 'ranOn'>): ReturnType<typeof sessionFromBody> {
  const providerId = ProviderIdSchema.safeParse(record.ranOn?.providerId);
  return sessionFromBody(providerId.success ? { providerId: providerId.data, model: record.ranOn?.model } : {});
}
