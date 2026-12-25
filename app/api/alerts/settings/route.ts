import { z } from 'zod';
import { alertProblem, listen, phone, watcher } from '@/lib/alerts/service';
import { readSent } from '@/lib/alerts/sentLog';
import { AlertSettingsSchema, alertSettingsView, saveAlertSettings } from '@/lib/alerts/settings';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const secret = z.string().max(500).regex(/^[^\r\n]*$/).optional();
const Body = z.object({ settings: AlertSettingsSchema, smtpPassword: secret, ntfyToken: secret }).strict();

/** The choices, and only whether each secret is set. A secret is never sent back. */
export async function GET() {
  return Response.json({ ...(await alertSettingsView()), problem: alertProblem(), sent: await readSent() });
}

export async function PUT(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return Response.json({ error: issue?.message ?? 'Check the values and try again.', field: issue?.path.join('.') }, { status: 400 });
  }
  const { settings, smtpPassword, ntfyToken } = parsed.data;
  if (settings.email.enabled && !settings.email.to) return Response.json({ error: 'Enter the address to send alerts to.', field: 'settings.email.to' }, { status: 400 });
  if (settings.ntfy.enabled && !settings.ntfy.topic) return Response.json({ error: 'Enter a topic.', field: 'settings.ntfy.topic' }, { status: 400 });
  await saveAlertSettings(settings, { smtpPassword, ntfyToken });
  // A new mailbox or topic needs a new connection.
  watcher().stop();
  phone().stop();
  listen();
  return Response.json({ ...(await alertSettingsView()), problem: null, sent: await readSent() });
}
