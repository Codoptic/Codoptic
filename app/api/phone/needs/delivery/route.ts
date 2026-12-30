import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { settleDeliveryChoice } from '@/lib/needsYou/deliveryChoice';
import { COULD_NOT_SEND } from '@/lib/needsYou/format';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({
  requestId: z.string().min(8).max(64),
  projectRoot: z.string().min(1).max(1_000),
  key: z.string().min(1).max(300),
  choice: z.enum(['review', 'draft', 'fix']),
});
const SAID = { review: 'Opened for review.', draft: 'Opened as a draft.', fix: 'Fix started.' } as const;

/** The same yes or fix as the Mac's Needs you, from the phone's list. The one settle is shared, so the same checks apply. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'That could not be read. Reload the page and try again.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:needs:${parsed.data.requestId}`, async () => {
    const settled = await settleDeliveryChoice(parsed.data);
    if (settled.status === 200) return { ok: true as const, said: SAID[parsed.data.choice] };
    return { ok: false as const, code: settled.status === 409 ? 'gone' : 'failed', said: typeof settled.body.error === 'string' ? settled.body.error : COULD_NOT_SEND };
  });
  return Response.json(result, { status: result.ok ? 200 : result.code === 'gone' ? 409 : 502 });
}
