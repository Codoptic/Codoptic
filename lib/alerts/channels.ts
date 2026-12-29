import { execFile } from 'node:child_process';
import { markdownMailWithPictures } from '@/lib/outbound/email';
import type { NtfyMessage } from './message';
import { ALERT_HEADER, newAlertMessageId } from './replies';
import { recorded } from './sentLog';
import { alertAddresses, mailAccount, type AlertSecrets, type AlertSettings } from './settings';

const SEND_TIMEOUT_MS = 20_000;

export interface Mail {
  subject: string;
  text: string;
  html?: string;
}

/** Resolves with the addresses the mail server refused. It throws only when nobody got the message. */
export async function sendEmail(settings: AlertSettings, secrets: AlertSecrets, mail: Mail): Promise<string[]> {
  let refused: string[] = [];
  await recorded('email', mail.subject, async () => {
    const sent = await email(settings, secrets, mail);
    refused = sent.refused;
    return sent.answer;
  });
  return refused;
}

const SUBJECT_MOST = 200;

/** One line, cut to length. A reply code at the end is what lets a reply act, so the words before it are cut instead. */
function fitSubject(subject: string): string {
  const line = subject.replace(/[\r\n]+/g, ' ');
  if (line.length <= SUBJECT_MOST) return line;
  const code = / \[Codoptic [^\]]*\]$/.exec(line)?.[0] ?? '';
  return `${line.slice(0, SUBJECT_MOST - code.length)}${code}`;
}

async function email(settings: AlertSettings, secrets: AlertSecrets, mail: Mail): Promise<{ answer: string; refused: string[] }> {
  const account = mailAccount(settings, secrets);
  if (!account) throw new Error('No mailbox is set up to send from.');
  const to = alertAddresses(settings.email.to);
  if (!to.length) throw new Error('Enter the address to send alerts to.');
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
    const sent = await transport.sendMail({
      from: { name: 'Codoptic', address: account.user },
      to,
      subject: fitSubject(mail.subject),
      // A message given as words only, such as a confirmation, is drawn here.
      ...(mail.html ? { text: mail.text, html: mail.html } : await markdownMailWithPictures(mail.text)),
      messageId: newAlertMessageId(account.user),
      headers: { [ALERT_HEADER]: '1', 'Auto-Submitted': 'auto-generated' },
    });
    // The server takes the message when at least one address is good, and lists the others.
    const refused = (sent.rejected ?? []).map(String);
    const took = `The mail server took it: ${sent.response}`;
    // Refusals first: the list of sent messages cuts a long answer short.
    return { refused, answer: refused.length ? `Refused: ${refused.join(', ')}. ${took}` : took };
  } finally {
    transport.close();
  }
}

/** `sequence` names a notification: sending the same one again replaces what the phone shows. */
export const sendNtfy = (settings: AlertSettings, secrets: AlertSecrets, message: NtfyMessage, sequence?: string): Promise<void> => recorded('ntfy', message.title, () => ntfy(settings, secrets, message, sequence));

async function ntfy(settings: AlertSettings, secrets: AlertSecrets, message: NtfyMessage, sequence?: string): Promise<string> {
  if (!settings.ntfy.topic) throw new Error('Enter a topic.');
  const response = await fetch(settings.ntfy.server, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(secrets.ntfyToken ? { Authorization: `Bearer ${secrets.ntfyToken}` } : {}) },
    body: JSON.stringify({ topic: settings.ntfy.topic, ...message, ...(sequence ? { sequence_id: sequence } : {}) }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`The ntfy server answered ${response.status}.`);
  return `Accepted by ${new URL(settings.ntfy.server).host}`;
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
