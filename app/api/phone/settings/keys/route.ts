import { z } from 'zod';
import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { KEY_CONFIRM, keysView, KeyProviderSchema, removeKey, saveKey } from '@/lib/remote/settingsKeys';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestId = z.string().min(8).max(64);
/** A key is 8 to 500 characters with no spaces. The shape is checked in settingsKeys; the error never repeats the key. */
const Save = z.strictObject({ requestId, toolCallId: z.literal(KEY_CONFIRM), provider: KeyProviderSchema, key: z.string().max(500) });
const Remove = z.strictObject({ requestId, toolCallId: z.literal(KEY_CONFIRM), provider: KeyProviderSchema, remove: z.literal(true) });

/** Which services have a key, and whether it is from the environment or saved here. Never a key, a part of one, or its length. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(await keysView());
}

/** Saves, replaces or removes a key. The passkey must have been checked for this request first. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const confirmed = caller.confirmed ? decodeURIComponent(caller.confirmed) : null;
  if (confirmed !== KEY_CONFIRM) return Response.json({ ok: false, code: 'confirm', said: 'Confirm this with your passkey.' }, { status: 403 });
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const remove = Remove.safeParse(read.value);
  const save = remove.success ? null : Save.safeParse(read.value);
  if (!remove.success && !save?.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a service, then enter its key.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${remove.success ? remove.data.requestId : save!.data!.requestId}`, () =>
    remove.success ? removeKey(remove.data.provider) : saveKey(save!.data!.provider, save!.data!.key),
  );
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
