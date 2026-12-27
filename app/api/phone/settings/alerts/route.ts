import { z } from 'zod';
import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { ALERT_CONFIRM, movesAlerts, alertsView, saveAlertsFromPhone, testAlertFromPhone } from '@/lib/remote/settingsAlerts';
import { AlertSettingsSchema } from '@/lib/alerts/settings';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestId = z.string().min(8).max(64);
const secret = z.string().max(500).regex(/^[^\r\n]*$/).optional();
const Body = z.discriminatedUnion('do', [
  z.strictObject({ requestId, do: z.literal('save'), toolCallId: z.literal(ALERT_CONFIRM).optional(), settings: AlertSettingsSchema, smtpPassword: secret, ntfyToken: secret }),
  z.strictObject({ requestId, do: z.literal('test'), channel: z.enum(['mac', 'email', 'ntfy']) }),
]);

/** The choices and whether each secret is set. A secret is never sent back. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(await alertsView());
}

/** Saves the choices, or sends a test alert. A secret sent here replaces the stored one and is never read back. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Check the alert settings and try again.' }, { status: 400 });
  const body = parsed.data;
  const confirmed = caller.confirmed ? decodeURIComponent(caller.confirmed) : null;
  if (body.do === 'save' && confirmed !== ALERT_CONFIRM && (await movesAlerts(body.settings, body))) return Response.json({ ok: false, code: 'confirm', said: 'Confirm this with your passkey.' }, { status: 403 });
  const result = await once(`${caller.phoneId}:${body.requestId}`, () =>
    body.do === 'save' ? saveAlertsFromPhone(body.settings, { smtpPassword: body.smtpPassword, ntfyToken: body.ntfyToken }) : testAlertFromPhone(body.channel),
  );
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
