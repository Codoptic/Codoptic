/**
 * Gmail calls (Gmail API, users.messages and users.drafts; checked 1 January 2027 at developers.google.com/workspace/gmail/api/reference/rest).
 * Returns data. The caller words it for the person or the model. Mail is written by others: every field here is untrusted text.
 */
import { randomBytes } from 'node:crypto';
import { markdownMail } from '../outbound/email';
import { EMAIL } from '../tic/connectors/recipients';
import { GoogleError, apiJson, type Resolved, type Session } from './client';

export const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

const NO_BREAKS = /[\r\n\0]/;

/** A header value encoded for an RFC 2047 word when it is not plain ASCII. Line breaks are refused, never folded. */
function headerValue(value: string): string {
  if (NO_BREAKS.test(value)) throw new GoogleError('header', 'Keep the recipients and subject to one line.');
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** An RFC 2822 message as Gmail's raw field wants it (base64url). */
export function buildRawMessage(to: string[], subject: string, body: string): string {
  for (const address of to) {
    if (NO_BREAKS.test(address) || !EMAIL.test(address)) throw new GoogleError('header', 'Give email addresses only.');
  }
  // The body is Markdown, so it goes out as plain words and as a page.
  const { text, html } = markdownMail(body);
  const boundary = `=_codoptic_${randomBytes(12).toString('hex')}`;
  const part = (type: string, content: string) => [
    `--${boundary}`,
    `Content-Type: text/${type}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    (Buffer.from(content, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n'),
  ];
  const lines = [
    `To: ${to.map(headerValue).join(', ')}`,
    `Subject: ${headerValue(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('plain', text),
    ...part('html', html),
    `--${boundary}--`,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

export function plainText(part?: GmailPart): string {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const child of part.parts ?? []) {
    const found = plainText(child);
    if (found) return found;
  }
  return '';
}

export function header(payload: { headers?: Array<{ name?: string; value?: string }> } | undefined, name: string): string {
  return payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

export interface MailSummary { id: string; date: string; from: string; subject: string }

export async function searchMail(r: Resolved, s: Session, query: string, max: number): Promise<MailSummary[]> {
  const list = await apiJson(r, s, 'GET', `${GMAIL}/messages?${new URLSearchParams({ q: query, maxResults: String(max) })}`);
  const ids = Array.isArray(list.messages) ? (list.messages as Array<{ id?: string }>).map((m) => m.id ?? '').filter(Boolean) : [];
  const out: MailSummary[] = [];
  for (const id of ids) {
    const meta = await apiJson(r, s, 'GET', `${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
    const payload = meta.payload as { headers?: Array<{ name?: string; value?: string }> } | undefined;
    out.push({ id, date: header(payload, 'Date'), from: header(payload, 'From'), subject: header(payload, 'Subject') });
  }
  return out;
}

export interface MailMessage { from: string; to: string; date: string; subject: string; body: string }

export async function readMail(r: Resolved, s: Session, id: string): Promise<MailMessage> {
  const message = await apiJson(r, s, 'GET', `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
  const payload = message.payload as (GmailPart & { headers?: Array<{ name?: string; value?: string }> }) | undefined;
  const body = plainText(payload) || (typeof message.snippet === 'string' ? message.snippet : '');
  return { from: header(payload, 'From'), to: header(payload, 'To'), date: header(payload, 'Date'), subject: header(payload, 'Subject'), body };
}

export async function draftMail(r: Resolved, s: Session, to: string[], subject: string, body: string): Promise<string> {
  const draft = await apiJson(r, s, 'POST', `${GMAIL}/drafts`, { message: { raw: buildRawMessage(to, subject, body) } });
  return String(draft.id ?? '');
}

/** Sends once. Not retried by the caller: a send that may have gone is never sent again. */
export async function sendMail(r: Resolved, s: Session, to: string[], subject: string, body: string): Promise<void> {
  await apiJson(r, s, 'POST', `${GMAIL}/messages/send`, { raw: buildRawMessage(to, subject, body) });
}
