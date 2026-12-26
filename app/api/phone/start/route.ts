import { once, start, StartSchema } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.phoneMedia);
  if (!read.ok) return read.response;
  const parsed = StartSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a project and say what to do.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, () => start(parsed.data));
  return Response.json(result, { status: result.ok ? 201 : 409 });
}
