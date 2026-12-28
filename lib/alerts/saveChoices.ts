import { alertProblem, listen, phone, watcher } from './service';
import { readSent } from './sentLog';
import { alertSettingsView, saveAlertSettings, type AlertSettings } from './settings';

/**
 * Saves the alert choices from the laptop's Settings page or the phone's Alerts page, the one place both go through. A
 * secret left undefined keeps its value; an empty one removes it. Returns what to show, or the field to fix.
 */
export type AlertSaveResult =
  | { ok: true; view: Awaited<ReturnType<typeof alertSettingsView>> & { problem: string | null; sent: Awaited<ReturnType<typeof readSent>> } }
  | { ok: false; error: string; field?: string };

export async function saveAlertChoices(settings: AlertSettings, secrets: { smtpPassword?: string; ntfyToken?: string } = {}): Promise<AlertSaveResult> {
  if (settings.email.enabled && !settings.email.to) return { ok: false, error: 'Enter the address to send alerts to.', field: 'settings.email.to' };
  if (settings.ntfy.enabled && !settings.ntfy.topic) return { ok: false, error: 'Enter a topic.', field: 'settings.ntfy.topic' };
  await saveAlertSettings(settings, secrets);
  // A new mailbox or topic needs a new connection.
  watcher().stop();
  phone().stop();
  listen();
  return { ok: true, view: { ...(await alertSettingsView()), problem: alertProblem(), sent: await readSent() } };
}

/** What went wrong with a test alert, in words a person can act on. The mail server's own text can hold the account, so it is not passed on. */
export function testFailure(error: unknown): string {
  const { code, rejected } = error as { code?: string; rejected?: string[] };
  // Every address refused: the server was reached, and these are the person's own addresses.
  if (code === 'EENVELOPE' && rejected?.length) return `The mail server refused ${rejected.join(', ')}. Nothing was sent.`;
  if (code === 'EAUTH') return 'The mail server refused the sign-in. Check the user name and password.';
  if (code) return 'The server could not be reached. Check its address and port.';
  return error instanceof Error && error.name === 'Error' ? error.message : 'The server could not be reached. Check its address.';
}
