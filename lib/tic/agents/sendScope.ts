/**
 * What a grant may ever cover. Only an email to named people, from a Tic-owned connector, with no copies, no group
 * address and no attachment from outside Tic's folder. Calendar invitations, public posts, purchases, deletions, page
 * actions and messages to the person are never covered. REVIEWED lists every file that sets kind 'send'; a new one must
 * be added here by hand, and the test fails until it is.
 */
import path from 'node:path';
import type { Action } from '../policy';
import { toRecipients } from '../connectors/recipients';

const ADDRESSES = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
export const addressesIn = (input: unknown): string[] => [...new Set((JSON.stringify(input ?? null).match(ADDRESSES) ?? []).map((address) => address.toLowerCase()))];

/** Tool names a grant may cover. Anything else is refused whatever the rule says. */
export const GRANTABLE_SEND_TOOLS: ReadonlySet<string> = new Set(['gmail_send', 'mail_send']);

/** Every source file that sets kind 'send', with the reason it is or is not grantable. */
export const REVIEWED_SEND_SOURCES: Record<string, string> = {
  'lib/tic/connectors/google.ts': 'gmail_send grantable; gcal_add excluded (sends invitations to guests)',
  'lib/tic/connectors/apple.ts': 'mail_send grantable; calendar_add excluded (sends invitations to invitees)',
  'lib/tic/tools/core.ts': 'message to the person (toOwner) is never a grant; it is already allowed by its own rule',
  'lib/tic/tools/browser.ts': 'every page action is once-only and excluded',
  'lib/tic/tools/computer.ts': 'use of a Mac app is once-only and excluded',
};

/** Local parts that name a group, a shared box or a list rather than a person. */
const GROUP_LOCAL = /^(all|team|teams|everyone|everybody|info|sales|support|admin|hello|contact|contacts|noreply|no-reply|donotreply|staff|office|news|newsletter|list|lists|group|groups|hr|billing|accounts|help|mailing|marketing|dev|devs|eng|press|careers|jobs|reception|enquiries|enquiry)$/i;

/** A person's address: an email address whose first part does not read as a group. */
export function personAddress(address: string): boolean {
  const at = address.lastIndexOf('@');
  if (at < 1) return false;
  const local = address.slice(0, at);
  return !GROUP_LOCAL.test(local) && !/(^|[-_.])(all|team|group|list)([-_.]|$)/i.test(local);
}

export type ScopeCheck = { ok: true } | { ok: false; why: string };

/** Is this one send a thing a grant may cover? Checked before any grant is looked at, so no grant can widen it. */
export function grantableSend(action: Pick<Action, 'tool' | 'kind' | 'toOwner' | 'once'>, input: Record<string, unknown>, ticFolder: string): ScopeCheck {
  if (action.kind !== 'send') return { ok: false, why: 'Only a send can be agreed in advance.' };
  if (action.toOwner) return { ok: false, why: 'A message to you is not a send to someone else.' };
  if (action.once) return { ok: false, why: 'This is a one-time action and cannot be agreed in advance.' };
  if (!GRANTABLE_SEND_TOOLS.has(action.tool)) return { ok: false, why: `${action.tool} cannot be agreed in advance.` };
  for (const key of ['cc', 'bcc', 'copy', 'blind_copy']) {
    if (input[key] !== undefined && input[key] !== null && input[key] !== '' && !(Array.isArray(input[key]) && input[key].length === 0)) {
      return { ok: false, why: 'Copies to other people cannot be agreed in advance.' };
    }
  }
  // Only the `to` field is read, with the send tool's own rule. An address in the body is words, not a recipient.
  const recipients = toRecipients(input);
  if (!recipients) return { ok: false, why: 'The recipients are not email addresses the send would accept.' };
  if (!recipients.length) return { ok: false, why: 'No recipient is named.' };
  const group = recipients.find((address) => !personAddress(address));
  if (group) return { ok: false, why: `${group} looks like a group address, not a person.` };
  if (input.attachments !== undefined) {
    if (!Array.isArray(input.attachments) || !input.attachments.every((item) => typeof item === 'string')) return { ok: false, why: 'The attachments are not readable.' };
    const root = path.resolve(ticFolder);
    for (const item of input.attachments as string[]) {
      const resolved = path.resolve(item);
      if (!resolved.startsWith(`${root}${path.sep}`)) return { ok: false, why: 'An attachment from outside Tic’s folder cannot be agreed in advance.' };
    }
  }
  return { ok: true };
}
