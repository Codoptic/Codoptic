import { once } from '@/lib/remote/actions';
import { EFFORT_LEVELS, requestedEffort } from '@/lib/agent/providers/effort';
import { phoneCaller, notThePhone } from '@/lib/remote/gate';
import { modelsView, savePhoneDefaults } from '@/lib/remote/settingsModels';
import { PHONE_MODELS } from '@/lib/remote/options';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({
  requestId: z.string().min(8).max(64),
  model: z.enum(PHONE_MODELS).or(z.literal('')),
  thinking: z.boolean().optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
});

/** Which providers can answer now, the models a phone may use, and the defaults new phone sessions start with. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(modelsView());
}

/** Saves the default model and thinking for new sessions started from a phone. Kept on this Mac. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a model and effort, then try again.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, async () => {
    await savePhoneDefaults({ model: parsed.data.model, effort: requestedEffort(parsed.data) ?? 'off' });
    return { ok: true as const, said: 'Saved. New sessions from your phone start with this.' };
  });
  return Response.json(result);
}
