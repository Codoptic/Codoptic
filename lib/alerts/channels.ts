import { execFile } from 'node:child_process';
import type { NtfyMessage } from './message';
import { ALERT_HEADER } from './replies';
import { mailAccount, type AlertSecrets, type AlertSettings } from './settings';

const SEND_TIMEOUT_MS = 20_000;

export interface Mail {
  subject: string;
  text: string;
  html?: string;
}

export async function sendEmail(settings: AlertSettings, secrets: AlertSecrets, mail: Mail): Promise<void> {
  const account = mailAccount(settings, secrets);
  if (!account) throw new Error('No mailbox is set up to send from.');
  if (!settings.email.to) throw new Error('Enter the address to send alerts to.');
  const { createTransport } = await import('nodemailer');
  const transport = createTransport({
    host: account.host,
    port: account.port,
    secure: account.port === 465,
    // Any other port must switch to TLS before the password is sent.
    requireTLS: account.port !== 465,
    auth: { user: account.user, pass: account.password },
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
  try {
    await transport.sendMail({
      from: { name: 'Codoptic', address: account.user },
      to: settings.email.to,
      subject: mail.subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text: mail.text,
      ...(mail.html ? { html: mail.html } : {}),
      headers: { [ALERT_HEADER]: '1', 'Auto-Submitted': 'auto-generated' },
    });
  } finally {
    transport.close();
  }
}

/** `sequence` names a notification: sending the same one again replaces what the phone shows. */
export async function sendNtfy(settings: AlertSettings, secrets: AlertSecrets, message: NtfyMessage, sequence?: string): Promise<void> {
  if (!settings.ntfy.topic) throw new Error('Enter a topic.');
  const response = await fetch(settings.ntfy.server, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(secrets.ntfyToken ? { Authorization: `Bearer ${secrets.ntfyToken}` } : {}) },
    body: JSON.stringify({ topic: settings.ntfy.topic, ...message, ...(sequence ? { sequence_id: sequence } : {}) }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`The ntfy server answered ${response.status}.`);
}

/** A macOS notification for when no Codoptic tab can show one. The words are arguments, never part of the script. */
export function notifyMac(title: string, text: string): Promise<void> {
  if (process.platform !== 'darwin') return Promise.resolve();
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, text],
      { timeout: 10_000 },
      (error) => (error ? reject(new Error('macOS did not show the notification.')) : resolve()),
    );
  });
}
