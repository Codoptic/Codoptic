import { budgetsView, saveBudgets } from '@/lib/analytics/api';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(budgetsView());
}

/**
 * Saves the limits from the phone. Changing a limit changes what a run may do, so it needs the passkey confirmation for this
 * request: the gateway passes it on as the caller's confirmed id, and it must match the request's toolCallId.
 */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const { toolCallId, ...body } = (read.value && typeof read.value === 'object' ? read.value : {}) as { toolCallId?: unknown } & Record<string, unknown>;
  const confirmed = caller.confirmed ? decodeURIComponent(caller.confirmed) : null;
  if (!confirmed || typeof toolCallId !== 'string' || toolCallId !== confirmed) {
    return Response.json({ error: { code: 'confirm', message: 'Confirm this with your passkey.' } }, { status: 403 });
  }
  return saveBudgets(body);
}
