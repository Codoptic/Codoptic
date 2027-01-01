/**
 * Outlook mail through Microsoft Graph (mail: /me/messages, /me/sendMail; checked 1 January 2027 at learn.microsoft.com/graph/api, the
 * sendMail page updated 19 June 2026). Returns data; the caller words it. Mail is written by others: every field is untrusted text.
 *
 * A send returns 202 with no body and saves to Sent Items (the page). A send that times out or is cut off is never repeated: the client
 * says it may have gone (client.ts, unknownOutcome).
 */
import { markdownMail } from '../outbound/email';
import { EMAIL } from '../tic/connectors/recipients';
import { GRAPH, MicrosoftError, call, callJson, pages, type Resolved, type Session } from './client';
import { htmlToText } from './html';

const NO_BREAKS = /[\r\n\0]/;

export interface MailSummary { id: string; date: string; from: string; subject: string }
export interface MailMessage { from: string; to: string; date: string; subject: string; body: string; hiddenLeftOut: number }

/** Addresses given by the person or the model are checked before any request: one line each, and a plain address. */
export function checkAddresses(to: string[]): string[] {
  for (const address of to) {
    if (NO_BREAKS.test(address) || !EMAIL.test(address)) throw new MicrosoftError('header', 'Give email addresses only.');
  }
  return to;
}

const recipients = (to: string[]) => to.map((address) => ({ emailAddress: { address } }));
const who = (value: unknown): string => {
  const e = (value as { emailAddress?: { name?: string; address?: string } } | undefined)?.emailAddress;
  if (!e) return '';
  return e.name && e.address ? `${e.name} <${e.address}>` : (e.address ?? e.name ?? '');
};

/** Searches the mailbox. $top is capped by the caller; the words are quoted so Graph reads them as one search. */
export async function searchMail(r: Resolved, s: Session, query: string, max: number): Promise<MailSummary[]> {
  const words = query.replace(/"/g, '').trim();
  const url = `${GRAPH}/me/messages?${new URLSearchParams({ $search: `"${words}"`, $top: String(max), $select: 'id,subject,from,receivedDateTime' })}`;
  const { items } = await pages(r, s, url, { ConsistencyLevel: 'eventual' }, 1);
  return items.map((m) => ({ id: String(m.id ?? ''), date: String(m.receivedDateTime ?? ''), from: who(m.from), subject: String(m.subject ?? '') }));
}

export async function readMail(r: Resolved, s: Session, id: string): Promise<MailMessage> {
  const m = await callJson(r, s, `${GRAPH}/me/messages/${encodeURIComponent(id)}?$select=subject,from,toRecipients,receivedDateTime,body,bodyPreview`);
  const body = (m.body ?? {}) as { contentType?: string; content?: string };
  const converted = body.contentType?.toLowerCase() === 'html' ? htmlToText(body.content ?? '') : { text: body.content ?? String(m.bodyPreview ?? ''), hiddenLeftOut: 0 };
  const to = Array.isArray(m.toRecipients) ? (m.toRecipients as unknown[]).map(who).filter(Boolean).join(', ') : '';
  return { from: who(m.from), to, date: String(m.receivedDateTime ?? ''), subject: String(m.subject ?? ''), body: converted.text, hiddenLeftOut: converted.hiddenLeftOut };
}

/** Saves a draft. Nothing is sent. The body is the Markdown the person wrote, as HTML. */
export async function draftMail(r: Resolved, s: Session, to: string[], subject: string, body: string): Promise<string> {
  checkAddresses(to);
  if (NO_BREAKS.test(subject)) throw new MicrosoftError('header', 'Keep the subject to one line.');
  const { html } = markdownMail(body);
  const draft = await callJson(r, s, `${GRAPH}/me/messages`, { method: 'POST', json: { subject, body: { contentType: 'HTML', content: html }, toRecipients: recipients(to) } });
  return String(draft.id ?? '');
}

/** A reply draft to a message: Graph quotes the original; the person's words go first. Nothing is sent. */
export async function replyDraft(r: Resolved, s: Session, messageId: string, body: string): Promise<string> {
  const { html } = markdownMail(body);
  // createReply takes a comment, which Graph puts above the quoted message (the comment property is not verified on a real account).
  const draft = await callJson(r, s, `${GRAPH}/me/messages/${encodeURIComponent(messageId)}/createReply`, { method: 'POST', json: { comment: html } });
  return String(draft.id ?? '');
}

/** Sends once. Never repeated by the caller: a send that may have gone is not sent again. */
export async function sendMail(r: Resolved, s: Session, to: string[], subject: string, body: string): Promise<void> {
  checkAddresses(to);
  if (NO_BREAKS.test(subject)) throw new MicrosoftError('header', 'Keep the subject to one line.');
  const { html } = markdownMail(body);
  await call(r, s, `${GRAPH}/me/sendMail`, { method: 'POST', json: { message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: recipients(to) }, saveToSentItems: true } });
}
