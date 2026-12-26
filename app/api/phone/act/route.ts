import { act, ActSchema, once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.phoneMedia);
  if (!read.ok) return read.response;
  const parsed = ActSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'That could not be read. Reload the page and try again.' }, { status: 400 });
  const confirmed = caller.confirmed ? decodeURIComponent(caller.confirmed) : null;
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, () => act(parsed.data, confirmed));
  return Response.json(result, { status: result.ok ? 200 : result.code === 'confirm' ? 403 : 409 });
}
