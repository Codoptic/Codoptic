import { alertProblem, sendTestAlert } from '@/lib/alerts/service';
import { saveAlertChoices, testFailure } from '@/lib/alerts/saveChoices';
import { alertSettingsView, readAlertSettings, type AlertSettings } from '@/lib/alerts/settings';
import type { ActResult } from './types';

/**
 * The alerts page. Secrets (the mail password and the ntfy token) are only ever set or cleared here, never read: the view says
 * whether each is set. A change goes through the same save as the laptop's Settings page.
 */

export async function alertsView() {
  return { ...(await alertSettingsView()), problem: alertProblem() };
}

export const ALERT_CONFIRM = 'alert-address';

/**
 * Whoever receives the alerts can answer them, critical approvals included. So a change to where they go or who may answer
 * needs the passkey, as a critical approval on the phone does. Turning one off, or choosing which events it tells, does not.
 */
export async function movesAlerts(next: AlertSettings, secrets: { smtpPassword?: string; ntfyToken?: string }): Promise<boolean> {
  if (secrets.smtpPassword || secrets.ntfyToken) return true;
  const now = await readAlertSettings();
  const opens = (was: { enabled: boolean; replies: boolean }, will: { enabled: boolean; replies: boolean }) => (will.enabled && !was.enabled) || (will.replies && !was.replies);
  return (
    opens(now.email, next.email) || opens(now.ntfy, next.ntfy) || now.email.to !== next.email.to || now.ntfy.topic !== next.ntfy.topic || now.ntfy.server !== next.ntfy.server ||
    (Object.keys(next.email.server) as Array<keyof AlertSettings['email']['server']>).some((key) => now.email.server[key] !== next.email.server[key])
  );
}

/** `smtpPassword` and `ntfyToken`: a string replaces the secret, '' removes it, and absent keeps it. */
export async function saveAlertsFromPhone(settings: AlertSettings, secrets: { smtpPassword?: string; ntfyToken?: string }): Promise<ActResult> {
  const saved = await saveAlertChoices(settings, secrets);
  return saved.ok ? { ok: true, said: 'Saved. Alerts follow these settings from now on.' } : { ok: false, code: 'not_possible', said: saved.error };
}

export async function testAlertFromPhone(channel: 'mac' | 'email' | 'ntfy'): Promise<ActResult> {
  try {
    return { ok: true, said: await sendTestAlert(channel) };
  } catch (error) {
    return { ok: false, code: 'failed', said: testFailure(error) };
  }
}
