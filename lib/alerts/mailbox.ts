import type { FetchMessageObject, ImapFlow, MessageStructureObject } from 'imapflow';
import { isAutomatic, isForward, isFromOwner, openReplyCodes, replyText } from './replies';
import { alertAddresses, type MailAccount } from './settings';

/**
 * Watches the mailbox for answers, only while an alert is waiting for one. It searches the subject for its own one-time
 * codes and opens only those messages, so no other mail is ever read. New mail is announced by the server (IMAP IDLE); a
 * slow check covers a server that does not announce it.
 */

const CHECK_MS = 3 * 60_000;
const RETRY_FIRST_MS = 15_000;
const RETRY_MOST_MS = 10 * 60_000;
const MAX_REPLY_BYTES = 64 * 1024;

export interface Reply {
  code: string;
  /** The person's own words. Null when the mail could not be shown to come from them. */
  text: string | null;
}

export interface MailboxDeps {
  account: () => Promise<{ account: MailAccount; owner: string } | null>;
  onReply: (reply: Reply) => Promise<void>;
  connect?: (account: MailAccount) => Promise<ImapFlow>;
}

async function connectImap(account: MailAccount): Promise<ImapFlow> {
  const { ImapFlow: Client } = await import('imapflow');
  const client = new Client({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapPort === 993,
    ...(account.imapPort === 993 ? {} : { doSTARTTLS: true }),
    auth: { user: account.user, pass: account.password },
    tls: { minVersion: 'TLSv1.2' },
    logger: false,
  });
  // Without a listener a dropped connection would end the server process.
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

function plainTextPart(node: MessageStructureObject | undefined): string | null {
  if (!node) return null;
  if (node.type === 'text/plain') return node.part ?? '1';
  for (const child of node.childNodes ?? []) {
    const found = plainTextPart(child);
    if (found) return found;
  }
  return null;
}

async function readText(client: ImapFlow, message: FetchMessageObject): Promise<string> {
  const part = plainTextPart(message.bodyStructure);
  if (!part) return '';
  const download = await client.download(String(message.uid), part, { uid: true, maxBytes: MAX_REPLY_BYTES });
  if (!('content' in download) || !download.content) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of download.content) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

export class ReplyWatcher {
  private client: ImapFlow | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private readonly handled = new Set<string>();
  /** Why replies cannot be read just now, for the Settings page. */
  problem: string | null = null;

  constructor(private readonly deps: MailboxDeps) {}

  /** Starts watching, or checks now when already watching. */
  wake(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return this.busy;
    }
    this.busy = this.check().finally(() => {
      this.busy = null;
      if (this.again) {
        this.again = false;
        void this.wake();
      }
    });
    return this.busy;
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.client?.close();
    this.client = null;
  }

  private async check(): Promise<void> {
    clearTimeout(this.timer);
    const target = openReplyCodes().length ? await this.deps.account() : null;
    if (!target) return this.stop();
    try {
      if (!this.client?.usable) {
        this.client = await (this.deps.connect ?? connectImap)(target.account);
        await this.client.mailboxOpen('INBOX', { readOnly: true });
        this.client.on('exists', () => void this.wake());
      }
      await this.scan(this.client, target);
      this.failures = 0;
      this.problem = null;
    } catch (error) {
      this.failures += 1;
      // The server's own words can hold the account name, so only the kind of failure is kept.
      this.problem = (error as { authenticationFailed?: boolean }).authenticationFailed ? 'The mailbox refused the sign-in, so replies are not being read.' : 'The mailbox could not be reached, so replies are not being read. Trying again.';
      this.client?.close();
      this.client = null;
    }
    if (!openReplyCodes().length) return this.stop();
    this.timer = setTimeout(() => void this.wake(), this.failures ? Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** (this.failures - 1)) : CHECK_MS);
    this.timer.unref?.();
  }

  private async scan(client: ImapFlow, { account, owner }: { account: MailAccount; owner: string }): Promise<void> {
    for (const code of openReplyCodes()) {
      const found = await client.search({ subject: code, since: new Date(Date.now() - 2 * 24 * 60 * 60_000) }, { uid: true });
      if (!Array.isArray(found) || !found.length) continue;
      for (const message of await client.fetchAll(found, { uid: true, headers: true, bodyStructure: true, labels: true }, { uid: true })) {
        const key = `${code}:${message.uid}`;
        if (this.handled.has(key)) continue;
        this.handled.add(key);
        const headers = message.headers?.toString('utf8') ?? '';
        // A forward quotes the alert, code and all. Read as an answer, its first line would decline the request.
        if (isAutomatic(headers) || isForward(headers)) continue;
        const mail = { headers, text: '', labels: message.labels };
        // Any one of the addresses that were alerted may answer.
        const trusted = alertAddresses(owner).some((address) => isFromOwner(mail, address, account));
        await this.deps.onReply({ code, text: trusted ? replyText(await readText(client, message)) : null });
      }
    }
    if (this.handled.size > 2_000) this.handled.clear();
  }
}
