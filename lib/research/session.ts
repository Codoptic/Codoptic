import { unnamedProvider } from '@/lib/health/unnamedProvider';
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

/** Who asks for a model. Each one gets its own words when no model is set up, so the person knows which screen they were in. */
export type SessionCaller = 'codesign' | 'costudio' | 'research' | 'other';

/** The words for a missing model, per caller. Plain, and each says where to add one. */
const NO_MODEL_WORDS: Record<SessionCaller, string> = {
  codesign: 'Codesign needs a model to answer. Add one in Settings.',
  costudio: 'Costudio needs a model to answer. Add one in Settings, then send this again.',
  research: 'Research needs a model to run. Add one in Settings.',
  other: 'A model is needed to run this. Add one in Settings.',
};

/** Why a session could not be made. `no_model` is the machine-readable code a screen can act on (for example, with a link to Settings). */
export type SessionFailure = { ok: false; error: string; code?: 'no_model' };

export async function sessionFromBody(body: SessionInput, caller: SessionCaller = 'other'): Promise<{ ok: true; session: ProviderSession } | SessionFailure> {
  const providerId = body.providerId ?? unnamedProvider();
  let credentials: { apiKey: string; endpoint?: string };
  try {
    credentials = await resolveProviderCredentials(process.cwd(), { providerId, apiKey: body.apiKey ?? '', endpoint: body.endpoint });
  } catch (error) {
    return { ok: false, error: clientMessage(error) };
  }
  if (!credentials.apiKey && providerId !== 'local') return { ok: false, error: NO_MODEL_WORDS[caller], code: 'no_model' };
  // The provider's own default, as a run gets it. For FreeRouter that is an alias with a ladder of models behind it: one exact
  // model named here failed every follow-up once it left the gateway (404, 31 Dec 2026).
  const model = body.model || getProviderDefaultModel(providerId);
  if (!model) return { ok: false, error: `No model is chosen for ${providerId}. Pick one in Settings, then try again.`, code: 'no_model' };
  return { ok: true, session: { id: providerId, model, endpoint: credentials.endpoint, apiKey: credentials.apiKey } };
}

/** The model a stored report ran on, with the key this Mac holds for it now. */
export async function sessionFor(record: Pick<ResearchRecord, 'ranOn'>): ReturnType<typeof sessionFromBody> {
  const providerId = ProviderIdSchema.safeParse(record.ranOn?.providerId);
  return sessionFromBody(providerId.success ? { providerId: providerId.data, model: record.ranOn?.model } : {});
}
