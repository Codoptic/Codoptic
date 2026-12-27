import { z } from 'zod';
import { alertProblem } from '@/lib/alerts/service';
import { readSent } from '@/lib/alerts/sentLog';
import { saveAlertChoices } from '@/lib/alerts/saveChoices';
import { AlertSettingsSchema, alertSettingsView } from '@/lib/alerts/settings';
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
  const saved = await saveAlertChoices(settings, { smtpPassword, ntfyToken });
  if (!saved.ok) return Response.json({ error: saved.error, field: saved.field }, { status: 400 });
  return Response.json(saved.view);
}
