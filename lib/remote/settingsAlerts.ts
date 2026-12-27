import { alertProblem, sendTestAlert } from '@/lib/alerts/service';
import { saveAlertChoices, testFailure } from '@/lib/alerts/saveChoices';
import { alertSettingsView, type AlertSettings } from '@/lib/alerts/settings';
import type { ActResult } from './types';

/**
 * The alerts page. Secrets (the mail password and the ntfy token) are only ever set or cleared here, never read: the view says
 * whether each is set. A change goes through the same save as the laptop's Settings page.
 */

export async function alertsView() {
  return { ...(await alertSettingsView()), problem: alertProblem() };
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
