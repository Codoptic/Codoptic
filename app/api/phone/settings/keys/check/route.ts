import { z } from 'zod';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { checkKey, KeyProviderSchema } from '@/lib/remote/settingsKeys';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ provider: KeyProviderSchema });

/** Tests a saved key with the Mac's own check. It changes nothing, so no passkey: it says works, or the plain reason. */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a key to test.' }, { status: 400 });
  const result = await checkKey(parsed.data.provider);
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
