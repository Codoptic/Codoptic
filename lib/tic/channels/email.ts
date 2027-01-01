/**
 * Tic's own mailbox. The person creates one (for example a new Gmail account with an app password) and Tic watches its inbox.
 *
 * Only mail whose From is one of the owner's addresses, and whose mailbox provider signed a DMARC pass for the owner's domain, is the
 * owner's words. Everything else is counted in status and never answered; its sender and subject reach Tic only when the person set a
 * watch that matches them, marked as someone else's words. Replies go only to the
 * owner address that wrote, in the same thread, and at most 20 an hour. The password lives in the macOS Keychain, never in a file.
 */
import { noteTicMail } from '../watches';
import { noteChannelState } from './outage';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { answersAlert, isAutomatic, parseHeaders, replyText, senderAddress, withoutAlertCode } from '@/lib/alerts/replies';
import { markdownMailWithPictures } from '@/lib/outbound/email';
import type { MessageStructureObject } from 'imapflow';
import { ask, channelMessage } from '../service';
import { closeOpen, openMessage, queuedOpenKey, takeCutOff } from '../openMessages';
import { registerChannelSender } from '../channelReplies';
import { takeJobNotices } from '../jobs';
import { attachedFacts, composeMessage } from '../attachments';
import { TIC_FILE_BYTES_MAX } from '@/components/tic/attachFormat';
import { readSettings, saveSettings } from '../settings';
import { ticFolder } from '../store';
import type { Entry } from '../types';
import { shared } from '../shared';
import { pictureForReply, recordSentPicture, replyContext } from '../pictureReplies';

export const EMAIL_ACCOUNT = 'tic-email-password';
/** How many addresses the person may name as their own. */
export const MAX_OWNERS = 10;
export const REPLIES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;
const POLL_MS = 3 * 60_000;
const RETRY_FIRST_MS = 15_000;
const RETRY_MOST_MS = 10 * 60_000;
const MAX_BODY_BYTES = 64 * 1024;
/** More than this many new messages in one check are taken in later checks, so one burst cannot hold the loop. */
const MAX_NEW_PER_CHECK = 20;
const SEND_TIMEOUT_MS = 20_000;

const HOST = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.-]+$/, 'Enter a server name such as smtp.example.com.');
const PORT = z.number().int().min(1).max(65_535);

const OWNERS = z.array(z.email().max(254)).min(1).max(MAX_OWNERS);
export const OwnersSchema = z.object({ ownerAddresses: OWNERS }).strict();

/** What the set-up form sends. The password is only ever read here and passed to the Keychain. */
export const EmailSetupSchema = z.object({
  address: z.email().max(254),
  password: z.string().max(200),
  /** One address, or a list; the first of the list is where Tic writes on its own. */
  ownerAddress: z.email().max(254).optional(),
  ownerAddresses: OWNERS.optional(),
  imapHost: HOST.default('imap.gmail.com'),
  imapPort: PORT.default(993),
  smtpHost: HOST.default('smtp.gmail.com'),
  smtpPort: PORT.default(465),
}).strict();

export interface MailConfig {
  address: string;
  /** The person's own addresses, lower case. The first is where Tic writes on its own. */
  ownerAddresses: string[];
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}

const StoredSchema = z.object({
  address: z.string(),
  /** Written by earlier versions, which kept one address. */
  ownerAddress: z.string().optional(),
  ownerAddresses: z.array(z.string()).optional(),
  imapHost: z.string(),
  imapPort: z.number().int(),
  smtpHost: z.string(),
  smtpPort: z.number().int(),
  /** Messages up to this UID have been looked at. Set to the newest one at set-up, so old mail is never answered. */
  lastUid: z.number().int().min(0),
});
type Stored = Omit<z.infer<typeof StoredSchema>, 'ownerAddress' | 'ownerAddresses'> & { ownerAddresses: string[] };

export interface EmailCounts {
  /** Verified mail from the owner that was looked at. */
  fromOwner: number;
  replied: number;
  /** Owner mail not answered because the hourly limit was reached. */
  held: number;
  /** Owner mail that could not be answered or sent. */
  failed: number;
  /** Mail from anyone else. Never answered, never read by a model. */
  fromOthers: number;
  /** Mail that said it was from the owner but the provider did not confirm it. Never answered. */
  unverified: number;
  /** Auto-replies, bulk mail and Tic's own alerts. */
  automatic: number;
  /** Mail from Tic's own address, such as its replies coming back. */
  own: number;
}

export interface EmailStatus {
  configured: boolean;
  address?: string;
  ownerAddresses?: string[];
  state: 'off' | 'running' | 'stopped' | 'problem';
  /** Set when the mailbox cannot be read or a reply cannot be sent, in plain words. */
  problem?: string;
  counts: EmailCounts;
  repliesThisHour: number;
  replyLimit: number;
}

/** The part of an IMAP client Tic uses. Tests replace it; production wraps imapflow. */
export interface MailMessage {
  uid: number;
  headers?: Buffer;
  bodyStructure?: MessageStructureObject;
  labels?: Set<string>;
}

export interface MailClient {
  readonly usable: boolean;
  mailboxOpen(folder: string, options: { readOnly: boolean }): Promise<unknown>;
  search(query: { all?: boolean; uid?: string }, options: { uid: true }): Promise<number[] | false | undefined>;
  fetchAll(range: number[], query: { uid: true; headers: true; bodyStructure: true; labels: true }, options: { uid: true }): Promise<MailMessage[]>;
  download(uid: string, part: string, options: { uid: true; maxBytes: number }): Promise<{ content?: AsyncIterable<Uint8Array> | false }>;
  on(event: 'exists' | 'error', listener: () => void): unknown;
  close(): void;
}

export interface MailTransport {
  sendMail(message: { from: string; to: string; subject: string; text: string; html: string; inReplyTo?: string; references?: string; headers: Record<string, string>; attachments?: Array<{ filename: string; content: Buffer; contentType: string }> }): Promise<{ response?: string; messageId?: string }>;
  verify(): Promise<unknown>;
  close(): void;
}

/** Everything the channel reaches out to. Tests replace these; production uses the real ones. */
export interface EmailDeps {
  keychain: Pick<SecretKeychain, 'get' | 'set' | 'remove'>;
  connect: (config: MailConfig, password: string) => Promise<MailClient>;
  transport: (config: MailConfig, password: string) => Promise<MailTransport>;
  ask: typeof ask;
  now: () => number;
}

interface Runtime {
  counts: EmailCounts;
  /** The mailbox cannot be read. */
  readProblem: string | null;
  /** The last reply could not be sent. Cleared by the next reply that goes. */
  sendProblem: string | null;
  failures: number;
  replyTimes: number[];
}

interface Watch {
  timer?: ReturnType<typeof setTimeout>;
  stopped: boolean;
}

const runtimes = shared('email.runtimes', () => new Map<string, Runtime>());
const watches = shared('email.watches', () => new Map<string, Watch>());
const clients = shared('email.clients', () => new Map<string, MailClient>());
const checking = shared('email.checking', () => new Map<string, Promise<void>>());

const emptyCounts = (): EmailCounts => ({ fromOwner: 0, replied: 0, held: 0, failed: 0, fromOthers: 0, unverified: 0, automatic: 0, own: 0 });

function runtimeFor(ticId: string): Runtime {
  let runtime = runtimes.get(ticId);
  if (!runtime) {
    runtime = { counts: emptyCounts(), readProblem: null, sendProblem: null, failures: 0, replyTimes: [] };
    runtimes.set(ticId, runtime);
  }
  return runtime;
}

const defaults = (): EmailDeps => ({
  keychain: new SecretKeychain(),
  connect: connectImap,
  transport: smtpTransport,
  ask,
  now: () => Date.now(),
});

const withDeps = (overrides: Partial<EmailDeps> = {}): EmailDeps => ({ ...defaults(), ...overrides });

const file = (ticId: string) => path.join(ticFolder(ticId), 'email.json');

async function readStored(ticId: string): Promise<Stored | null> {
  try {
    const { ownerAddress, ownerAddresses, ...stored } = StoredSchema.parse(JSON.parse(await fs.readFile(file(ticId), 'utf8')));
    const owners = ownerList(ownerAddresses ?? [ownerAddress ?? '']);
    return owners.length ? { ...stored, ownerAddresses: owners } : null;
  } catch {
    return null;
  }
}

/** Trimmed, lower case, each once, empty ones left out. */
const ownerList = (addresses: readonly string[]) => [...new Set(addresses.map((one) => one.trim().toLowerCase()).filter(Boolean))];

async function writeStored(ticId: string, value: Stored): Promise<void> {
  await fs.mkdir(path.dirname(file(ticId)), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file(ticId), `${JSON.stringify(value)}\n`, 0o600);
}

/** Owner's domain, and the mailbox provider's own check domains (Gmail signs as google.com). */
function checkedBy(imapHost: string): string[] {
  const domain = imapHost.toLowerCase().split('.').slice(-2).join('.');
  return domain === 'gmail.com' ? ['google.com'] : domain === 'office365.com' ? ['outlook.com', 'office365.com'] : [domain];
}

/**
 * The owner's words are only mail that the mailbox provider's own check passed: its Authentication-Results header is the first
 * one in the message (the provider adds it above anything the sender wrote), it names the provider, and its DMARC result is a
 * pass for exactly the owner's domain. A second copy lower down is ignored.
 */
export function provenByProvider(headers: ReturnType<typeof parseHeaders>, config: { ownerAddress: string; imapHost: string }): boolean {
  const results = headers.find((header) => header.name === 'authentication-results');
  if (!results) return false;
  const [serverPart = '', ...checks] = results.value.split(';');
  const server = serverPart.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!checkedBy(config.imapHost).some((domain) => server === domain || server.endsWith(`.${domain}`))) return false;
  const dmarc = checks.map((part) => part.trim()).find((part) => /^dmarc=/i.test(part));
  if (!dmarc || !/^dmarc=pass(\s|$)/i.test(dmarc)) return false;
  const headerFrom = /(?:^|\s)header\.from=([^\s;]+)/i.exec(dmarc)?.[1]?.toLowerCase();
  return headerFrom === config.ownerAddress.toLowerCase().split('@')[1];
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

function hasForwardedNode(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.type === 'message/rfc822') return true;
  return (node.childNodes ?? []).some(hasForwardedNode);
}

/** Forwarding headers that mail programs put into the text itself. Their presence makes the text untrusted, never trusted. */
function hasInlineForward(text: string): boolean {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return lines.some((line, index) =>
    /^-{2,}\s*(Forwarded message|Original Message)\s*-{2,}\s*$/i.test(line.trim()) ||
    /^Begin forwarded message:/i.test(line.trim()) ||
    (/^\*?From:/.test(line.trim()) && lines.slice(index + 1, index + 4).some((next) => /^\*?(Sent|Date):/.test(next.trim()))),
  );
}

const ATTACHABLE = /\.(pdf|txt|md|markdown|csv|json|log|docx|xlsx|pptx|png|jpe?g|webp|gif)$/i;

/** The attachment parts of a message that Tic reads: named, of a kind it accepts, and small enough. */
function attachedPartsOf(node: MessageStructureObject | undefined): Array<{ part: string; name: string; size?: number }> {
  if (!node) return [];
  const own: Array<{ part: string; name: string; size?: number }> = [];
  const name = node.dispositionParameters?.filename ?? node.parameters?.name;
  if (node.part && name && ATTACHABLE.test(name) && (node.disposition === 'attachment' || node.dispositionParameters?.filename)) own.push({ part: node.part, name, ...(typeof node.size === 'number' ? { size: node.size } : {}) });
  return [...own, ...(node.childNodes ?? []).flatMap(attachedPartsOf)];
}

/** At most this many files are read from one mail, and their declared sizes add up to at most this many bytes. */
export const MAX_MAIL_FILES = 10;
const MAIL_FILES_BYTES_MAX = 16 * 1024 * 1024;

/**
 * The attachments of one mail, downloaded as they came, for the message to carry. The plan is made from the mail's own
 * structure before anything is downloaded: a part past the count, the total, or the size limit is skipped and said so.
 */
async function readAttachments(client: MailClient, message: MailMessage): Promise<{ refs: Array<{ name: string; data: string }>; skipped: string[] }> {
  const refs: Array<{ name: string; data: string }> = [];
  const skipped: string[] = [];
  const planned: Array<{ part: string; name: string }> = [];
  let declared = 0;
  for (const { part, name, size } of attachedPartsOf(message.bodyStructure)) {
    const declaredSize = size ?? 0;
    if (planned.length >= MAX_MAIL_FILES || declaredSize > TIC_FILE_BYTES_MAX || declared + declaredSize > MAIL_FILES_BYTES_MAX) {
      skipped.push(name);
      continue;
    }
    declared += declaredSize;
    planned.push({ part, name });
  }
  for (const { part, name } of planned) {
    const download = await client.download(String(message.uid), part, { uid: true, maxBytes: TIC_FILE_BYTES_MAX }).catch(() => ({ content: false as const }));
    if (!download.content) {
      skipped.push(name);
      continue;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of download.content) {
      size += chunk.length;
      if (size > TIC_FILE_BYTES_MAX) break;
      chunks.push(Buffer.from(chunk));
    }
    if (size > TIC_FILE_BYTES_MAX) skipped.push(name);
    else refs.push({ name, data: Buffer.concat(chunks).toString('base64') });
  }
  return { refs, skipped };
}

async function readPlainText(client: MailClient, message: MailMessage): Promise<string> {
  const part = plainTextPart(message.bodyStructure);
  if (!part) return '';
  const download = await client.download(String(message.uid), part, { uid: true, maxBytes: MAX_BODY_BYTES });
  if (!download.content) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of download.content) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

const cleanLine = (value: string, max: number) => value.replace(/[\r\n]+/g, ' ').trim().slice(0, max);

function messageIdOf(headers: ReturnType<typeof parseHeaders>): string | undefined {
  return headers.find((header) => header.name === 'message-id')?.value.match(/<[^<>\s]{1,300}>/)?.[0];
}

function referencesOf(headers: ReturnType<typeof parseHeaders>): string | undefined {
  const earlier = headers.find((header) => header.name === 'references')?.value.match(/<[^<>\s]{1,300}>/g) ?? [];
  const own = messageIdOf(headers);
  const all = [...new Set([...earlier, ...(own ? [own] : [])])].slice(-20);
  return all.length ? all.join(' ') : undefined;
}

function repliesInLastHour(runtime: Runtime, now: number): number {
  runtime.replyTimes = runtime.replyTimes.filter((at) => at > now - HOUR_MS);
  return runtime.replyTimes.length;
}

async function handleMessage(ticId: string, client: MailClient, config: Stored, message: MailMessage, deps: EmailDeps): Promise<void> {
  const runtime = runtimeFor(ticId);
  const headersText = message.headers?.toString('utf8') ?? '';
  const headers = parseHeaders(headersText);
  const from = headers.filter((header) => header.name === 'from');
  const sender = from.length === 1 ? senderAddress(from[0]!.value) : null;

  if (sender !== null && sender === config.address.toLowerCase()) return void (runtime.counts.own += 1);
  // Alerts are sent from this mailbox too, so the person's reply to one lands here. It is never a message to Tic. A forwarded alert is.
  if (sender !== null && config.ownerAddresses.includes(sender) && answersAlert(headers)) return void (runtime.counts.automatic += 1);
  // Watches on Tic's mailbox see every arrival, bank notices and strangers included. They only ever tell the person.
  const headerValue = (name: string) => cleanLine(headers.find((header) => header.name === name)?.value ?? '', 200);
  noteTicMail(ticId, { id: headerValue('message-id') || `uid-${message.uid}`, from: headerValue('from'), subject: headerValue('subject'), at: deps.now() });
  if (isAutomatic(headersText)) return void (runtime.counts.automatic += 1);
  if (sender === null || !config.ownerAddresses.includes(sender)) return void (runtime.counts.fromOthers += 1);
  // The provider's pass must be for the domain of the address that wrote, not of another of the person's addresses.
  if (!provenByProvider(headers, { ownerAddress: sender, imapHost: config.imapHost })) return void (runtime.counts.unverified += 1);

  runtime.counts.fromOwner += 1;
  // The hourly limit is checked before the body or any attachment is downloaded, so a held mail costs no download.
  if (repliesInLastHour(runtime, deps.now()) >= REPLIES_PER_HOUR) return void (runtime.counts.held += 1);
  const text = await readPlainText(client, message).catch(() => '');
  const own = replyText(text);
  // A quoted part is what the reply text cut off; a forwarded part is a whole message inside this one.
  const quoted = own !== text.replace(/\r\n/g, '\n').trim();
  const forwarded = hasForwardedNode(message.bodyStructure) || hasInlineForward(text);
  const { refs, skipped } = await readAttachments(client, message).catch(() => ({ refs: [], skipped: [] as string[] }));
  if (!own && !refs.length) return;
  // The files go into the message as the chat's own files do, so Tic reads them and can send a changed copy back.
  let words = own;
  if (refs.length) {
    try {
      words = (await composeMessage(ticId, own, refs, { via: 'email' })).text;
    } catch (error) {
      words = `${own}\n\n${error instanceof Error ? error.message : 'The attached files could not be read.'}`;
    }
  }
  if (skipped.length) words = `${words}\n\nNot read (Tic reads up to ${MAX_MAIL_FILES} files a mail, each under 4 MB, of kinds it reads): ${skipped.join(', ')}.`;
  // A reply to a picture Tic mailed is about that picture: Tic is told which one, beside the person's words.
  const inReplyTo = headers.find((header) => header.name === 'in-reply-to')?.value.match(/<[^<>\s]{1,300}>/)?.[0];
  const about = await pictureForReply(ticId, 'email', sender.toLowerCase(), inReplyTo);

  if (repliesInLastHour(runtime, deps.now()) >= REPLIES_PER_HOUR) return void (runtime.counts.held += 1);

  // The words of an attached file are as untrusted as a forward: anybody can have written them. The shared rule marks them.
  const facts = { private: true, ...attachedFacts(words), ...(quoted || forwarded ? { untrusted: true } : {}) };
  // Open until its answer is sent, so a restart in between says so (openMessages.ts). Mail is never answered in a chat, so the
  // queue's own close is not used: this handler closes it.
  const openKey = `em:${message.uid}`;
  await openMessage(ticId, { key: openKey, channel: 'email', target: sender, ...(messageIdOf(headers) ? { thread: messageIdOf(headers) } : {}), at: deps.now() });
  // A stop or a change of direction is read now, so the next check is not held up by a reply still being made.
  const handled = await channelMessage(ticId, words, 'email', facts, { sayFailure: true, openKey, replyTo: { channel: 'email', target: sender }, ...(about ? { about: replyContext(about) } : {}) }, deps.ask);
  if (handled.text) await sendAnswer(ticId, config, sender, headers, handled.text, deps, runtime);
  if (!handled.reply) return void (await closeOpen(ticId, openKey));
  track(handled.reply.then(async (entry: Entry | null) => {
    try {
      // A paused Tic has already said so once this hour; that is not a failure.
      if (!entry?.text) return void ((await readSettings(ticId)).paused ? (runtime.counts.held += 1) : (runtime.counts.failed += 1));
      await sendAnswer(ticId, config, sender, headers, entry.text, deps, runtime);
    } finally {
      await closeOpen(ticId, openKey);
    }
  }));
}

/** Replies still being made. The poller does not wait for them; tests and shutdown can. */
const pendingReplies = shared('email.pendingReplies', () => new Set<Promise<void>>());
function track(work: Promise<void>): void {
  const settled = work.catch(() => undefined);
  pendingReplies.add(settled);
  void settled.finally(() => pendingReplies.delete(settled));
}

/** Waits until every reply being made has been sent or has failed. */
export async function settleEmailReplies(): Promise<void> {
  while (pendingReplies.size) await Promise.all([...pendingReplies]);
}

/** Sends one reply in the same thread to the owner, marked as automatic. */
/** Sends one automatic mail from Tic's mailbox. Only the owner is ever written to: callers pass an owner address. */
async function deliver(config: Stored, deps: EmailDeps, runtime: Runtime, mail: { to: string; subject: string; text: string; inReplyTo?: string; references?: string }): Promise<void> {
  try {
    const transport = await deps.transport(config, await readPassword(deps));
    try {
      await transport.sendMail({
        from: config.address,
        to: mail.to,
        subject: mail.subject,
        ...(await markdownMailWithPictures(mail.text)),
        inReplyTo: mail.inReplyTo,
        references: mail.references,
        headers: { 'Auto-Submitted': 'auto-replied' },
      });
    } finally {
      transport.close();
    }
    runtime.replyTimes.push(deps.now());
    runtime.counts.replied += 1;
    runtime.sendProblem = null;
  } catch {
    runtime.counts.failed += 1;
    runtime.sendProblem = 'A reply could not be sent, so the owner has not had it. Tic will try the next message.';
  }
}

async function sendAnswer(ticId: string, config: Stored, sender: string, headers: ReturnType<typeof parseHeaders>, text: string, deps: EmailDeps, runtime: Runtime): Promise<void> {
  // No code goes back out: a reply to Tic's answer is talk with Tic, not an answer to the alert.
  const subject = cleanLine(withoutAlertCode(headers.find((header) => header.name === 'subject')?.value ?? ''), 200);
  // Only the person is ever written to: the verified address that wrote, never one named inside the mail.
  await deliver(config, deps, runtime, {
    to: sender,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject || 'your message'}`,
    text,
    inReplyTo: messageIdOf(headers),
    references: referencesOf(headers),
  });
}

const INTERRUPTED_MAIL = 'Tic restarted while working on your last message. Send it again if you still need it.';

/**
 * Mail open when the last process ended is said to be cut off, once, in its own thread (openMessages.ts). Queued mail is answered
 * as usual and is not reported. A mail whose owner address was since removed is dropped without a word.
 */
async function reportCutOff(ticId: string, config: Stored, deps: EmailDeps, runtime: Runtime): Promise<void> {
  const cut = await takeCutOff(ticId, 'email', (key) => queuedOpenKey(ticId, key)).catch(() => []);
  for (const item of cut) {
    if (!config.ownerAddresses.includes(item.target)) continue;
    await deliver(config, deps, runtime, { to: item.target, subject: 'Re: your message', text: INTERRUPTED_MAIL, inReplyTo: item.thread, references: item.thread });
  }
  // One mail per job cut off by a restart, to the owner address the job came from (jobs.ts).
  for (const notice of await takeJobNotices(ticId, 'email').catch(() => [])) {
    const to = notice.job.channel?.target;
    if (to && config.ownerAddresses.includes(to)) await deliver(config, deps, runtime, { to, subject: 'Re: your task', text: notice.text });
  }
}

async function readPassword(deps: EmailDeps): Promise<string> {
  const password = await deps.keychain.get(EMAIL_ACCOUNT);
  if (!password) throw new Error('No mailbox password is stored on this Mac.');
  return password;
}

function toConfig(stored: Stored): MailConfig {
  return { address: stored.address, ownerAddresses: stored.ownerAddresses, imapHost: stored.imapHost, imapPort: stored.imapPort, smtpHost: stored.smtpHost, smtpPort: stored.smtpPort };
}

/** One pass: look at what is new since the last pass and answer the owner's verified mail. */
async function checkOnce(ticId: string, deps: EmailDeps): Promise<void> {
  const runtime = runtimeFor(ticId);
  const stored = await readStored(ticId);
  const password = stored ? await deps.keychain.get(EMAIL_ACCOUNT).catch(() => null) : null;
  if (!stored || !password) {
    runtime.readProblem = null;
    return;
  }
  try {
    let client = clients.get(ticId);
    if (!client?.usable) {
      client = await deps.connect(toConfig(stored), password);
      await client.mailboxOpen('INBOX', { readOnly: true });
      client.on('exists', () => void checkEmailNow(ticId, deps));
      client.on('error', () => undefined);
      clients.set(ticId, client);
    }
    // A reply to a mail queued before a restart goes back to its owner through this mailbox.
    registerChannelSender('email', ticId, (target, text) => {
      if (!stored.ownerAddresses.includes(target)) return Promise.resolve();
      return deliver(stored, deps, runtime, { to: target, subject: 'Re: your message', text });
    });
    await reportCutOff(ticId, stored, deps, runtime);
    const found = await client.search({ uid: `${stored.lastUid + 1}:*` }, { uid: true });
    const uids = (Array.isArray(found) ? found : []).filter((uid) => uid > stored.lastUid).sort((a, b) => a - b).slice(0, MAX_NEW_PER_CHECK);
    if (uids.length) {
      const messages = await client.fetchAll(uids, { uid: true, headers: true, bodyStructure: true, labels: true }, { uid: true });
      for (const message of messages.sort((a, b) => a.uid - b.uid)) {
        await handleMessage(ticId, client, stored, message, deps);
        // Saved after each message, so a restart never answers the same one twice.
        stored.lastUid = message.uid;
        await writeStored(ticId, stored);
      }
      // Messages the server did not return are skipped, so they cannot hold up the rest.
      const last = uids[uids.length - 1]!;
      if (last > stored.lastUid) {
        stored.lastUid = last;
        await writeStored(ticId, stored);
      }
    }
    runtime.failures = 0;
    runtime.readProblem = null;
    void noteChannelState(ticId, 'email', 'running');
  } catch (error) {
    runtime.failures += 1;
    clients.get(ticId)?.close();
    clients.delete(ticId);
    // The server's own words can hold the account name, so only the kind of failure is kept.
    const refused = (error as { authenticationFailed?: boolean }).authenticationFailed === true;
    runtime.readProblem = refused
      ? 'The mailbox refused the sign-in, so mail is not being read.'
      : 'The mailbox could not be reached, so mail is not being read. Trying again.';
    // A refused sign-in stays refused until the person fixes it, so it is told; a dropped connection is retried, not told.
    if (refused) void noteChannelState(ticId, 'email', 'bad_token', runtime.readProblem);
  }
}

/** Runs one pass now. A pass already running is joined, not repeated. Exported for tests and for the Mac's "check now". */
export function checkEmailNow(ticId: string, options: Partial<EmailDeps> = {}): Promise<void> {
  const running = checking.get(ticId);
  if (running) return running;
  const pass = checkOnce(ticId, withDeps(options)).finally(() => checking.delete(ticId));
  checking.set(ticId, pass);
  return pass;
}

function scheduleNext(ticId: string, watch: Watch, deps: EmailDeps): void {
  if (watch.stopped) return;
  const failures = runtimeFor(ticId).failures;
  const delay = failures ? Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** (failures - 1)) : POLL_MS;
  clearTimeout(watch.timer);
  watch.timer = setTimeout(() => {
    void checkEmailNow(ticId, deps).finally(() => scheduleNext(ticId, watch, deps));
  }, delay);
  watch.timer.unref?.();
}

/**
 * Starts watching Tic's mailbox. Returns a stop function. A new message wakes the check at once when the server announces it
 * (IMAP IDLE); a slower check covers a server that does not. Only one watch runs per Tic.
 */
export function startEmail(ticId: string, options: Partial<EmailDeps> = {}): () => void {
  const existing = watches.get(ticId);
  if (existing) return () => stopEmail(ticId);
  const deps = withDeps(options);
  const watch: Watch = { stopped: false };
  watches.set(ticId, watch);
  void checkEmailNow(ticId, deps).finally(() => scheduleNext(ticId, watch, deps));
  return () => stopEmail(ticId);
}

/** Stops watching and closes the connection. Safe to call when nothing is running. */
export function stopEmail(ticId: string): void {
  const watch = watches.get(ticId);
  if (watch) {
    watch.stopped = true;
    clearTimeout(watch.timer);
    watches.delete(ticId);
  }
  clients.get(ticId)?.close();
  clients.delete(ticId);
}

/** Reads the mailbox and the sending server with the given settings. Returns the newest UID so old mail is skipped. */
async function testBoth(config: MailConfig, password: string, deps: EmailDeps): Promise<number> {
  let client: MailClient;
  try {
    client = await deps.connect(config, password);
  } catch (error) {
    throw new Error(refusal(error, 'The mailbox could not be reached. Check the server name and port.'));
  }
  let newest = 0;
  try {
    await client.mailboxOpen('INBOX', { readOnly: true });
    const all = await client.search({ all: true }, { uid: true });
    newest = (Array.isArray(all) ? all : []).reduce((max, uid) => Math.max(max, uid), 0);
  } catch (error) {
    throw new Error(refusal(error, 'The mailbox opened, but its inbox could not be read.'));
  } finally {
    client.close();
  }
  try {
    const transport = await deps.transport(config, password);
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  } catch {
    throw new Error('The sending server did not accept the sign-in. Check the address, the app password and the sending server.');
  }
  return newest;
}

function refusal(error: unknown, otherwise: string): string {
  return (error as { authenticationFailed?: boolean }).authenticationFailed ? 'The mailbox refused the sign-in. Check the address and the app password.' : otherwise;
}

function checkOwners(address: string, owners: readonly string[]): void {
  if (!owners.length) throw new Error('Add at least one address of your own.');
  if (owners.includes(address)) throw new Error('The owner’s address must be different from Tic’s own address.');
}

/** Changes whose mail counts as the person's, without asking for the mailbox password again. Only the app calls this. */
export async function saveOwners(ticId: string, input: unknown, options: Partial<EmailDeps> = {}): Promise<EmailStatus> {
  const parsed = OwnersSchema.safeParse(input);
  if (!parsed.success) throw new Error(`Enter between one and ${MAX_OWNERS} email addresses.`);
  const stored = await readStored(ticId);
  if (!stored) throw new Error('Set up the mailbox first.');
  const owners = ownerList(parsed.data.ownerAddresses);
  checkOwners(stored.address, owners);
  await writeStored(ticId, { ...stored, ownerAddresses: owners });
  return emailStatus(ticId, options);
}

/**
 * Sets the mailbox up from the env file when none was ever set up. Removing it in the app records that it is off, so it is not
 * brought back. TIC_EMAIL_OWNER may name several addresses, separated by commas.
 */
export async function adoptEnvEmail(ticId: string, options: Partial<EmailDeps> = {}): Promise<boolean> {
  const address = process.env.TIC_EMAIL_ADDRESS?.trim();
  const password = process.env.TIC_EMAIL_APP_PASSWORD?.trim();
  const ownerAddresses = ownerList((process.env.TIC_EMAIL_OWNER ?? '').split(','));
  if (!address || !password || !ownerAddresses.length) return false;
  if ((await readSettings(ticId)).email !== undefined || (await readStored(ticId))) return false;
  await saveEmail(ticId, { address, password, ownerAddresses }, options);
  return true;
}

/**
 * Tests both connections, then saves. Nothing is kept unless both work. The password goes to the Keychain and nowhere else.
 * Starting the watch is the caller's step (startEmail), so a test can drive the checks itself.
 */
export async function saveEmail(ticId: string, input: unknown, options: Partial<EmailDeps> = {}): Promise<EmailStatus> {
  const deps = withDeps(options);
  const parsed = EmailSetupSchema.safeParse(input);
  if (!parsed.success) throw new Error('Check the addresses, the server names and the ports.');
  const { data } = parsed;
  const config: MailConfig = {
    address: data.address.trim().toLowerCase(),
    ownerAddresses: ownerList(data.ownerAddresses ?? [data.ownerAddress ?? '']),
    imapHost: data.imapHost.toLowerCase(),
    imapPort: data.imapPort,
    smtpHost: data.smtpHost.toLowerCase(),
    smtpPort: data.smtpPort,
  };
  checkOwners(config.address, config.ownerAddresses);
  // Some providers show the app password in groups with spaces; the spaces are not part of it.
  const password = data.password.replace(/\s/g, '');
  if (!password) throw new Error('Enter the mailbox password.');

  const previous = await readStored(ticId);
  const newest = await testBoth(config, password, deps);
  await deps.keychain.set(EMAIL_ACCOUNT, password);
  stopEmail(ticId);
  // Mail that arrived before this set-up is not answered, so the baseline is the newest message already there.
  const lastUid = previous?.address === config.address ? previous.lastUid : newest;
  await writeStored(ticId, { ...config, lastUid });
  await saveSettings(ticId, { email: { on: true, address: config.address } });
  const runtime = runtimeFor(ticId);
  runtime.readProblem = null;
  runtime.failures = 0;
  return emailStatus(ticId, options);
}

/** Forgets the mailbox: stops watching, removes the password and the settings. */
export async function removeEmail(ticId: string, options: Partial<EmailDeps> = {}): Promise<void> {
  const deps = withDeps(options);
  stopEmail(ticId);
  await deps.keychain.remove(EMAIL_ACCOUNT);
  await fs.rm(file(ticId), { force: true });
  await saveSettings(ticId, { email: { on: false } });
  runtimes.delete(ticId);
}

/** What the Settings page may see. Never the password. */
export async function emailStatus(ticId: string, options: Partial<EmailDeps> = {}): Promise<EmailStatus> {
  const deps = withDeps(options);
  const [stored, password] = await Promise.all([readStored(ticId), deps.keychain.get(EMAIL_ACCOUNT).catch(() => null)]);
  const runtime = runtimeFor(ticId);
  const configured = Boolean(stored && password);
  const problem = runtime.readProblem ?? runtime.sendProblem;
  const state: EmailStatus['state'] = !configured ? 'off' : problem ? 'problem' : watches.has(ticId) ? 'running' : 'stopped';
  return {
    configured,
    ...(stored ? { address: stored.address, ownerAddresses: stored.ownerAddresses } : {}),
    state,
    ...(problem ? { problem } : {}),
    counts: { ...runtime.counts },
    repliesThisHour: repliesInLastHour(runtime, deps.now()),
    replyLimit: REPLIES_PER_HOUR,
  };
}

/**
 * Sends Tic's own message to the owner by mail, from Tic's mailbox. Returns false when no mailbox is set up or the send fails,
 * the same as the chat channels do.
 */
export async function sendEmailToOwner(ticId: string, subject: string, text: string, options: Partial<EmailDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const stored = await readStored(ticId);
  const password = stored ? await deps.keychain.get(EMAIL_ACCOUNT).catch(() => null) : null;
  if (!stored || !password) return false;
  const config = toConfig(stored);
  try {
    const transport = await deps.transport(config, password);
    try {
      await transport.sendMail({ from: config.address, to: config.ownerAddresses[0]!, subject: cleanLine(subject, 200) || 'Tic', ...(await markdownMailWithPictures(text)), headers: { 'Auto-Submitted': 'auto-generated' } });
    } finally {
      transport.close();
    }
    return true;
  } catch {
    return false;
  }
}

/** Production IMAP: TLS on 993, otherwise STARTTLS. Loaded only when used, so tests never open a connection. */
async function connectImap(config: MailConfig, password: string): Promise<MailClient> {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapPort === 993,
    ...(config.imapPort === 993 ? {} : { doSTARTTLS: true }),
    auth: { user: config.address, pass: password },
    tls: { minVersion: 'TLSv1.2' },
    logger: false,
  });
  // Without a listener a dropped connection would end the server process.
  client.on('error', () => undefined);
  await client.connect();
  return client as unknown as MailClient;
}

/** Production SMTP: TLS on 465, otherwise required STARTTLS before the password is sent. */
async function smtpTransport(config: MailConfig, password: string): Promise<MailTransport> {
  const { createTransport } = await import('nodemailer');
  const transport = createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    requireTLS: config.smtpPort !== 465,
    auth: { user: config.address, pass: password },
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
  return transport as unknown as MailTransport;
}

/** A checked file as a mail attachment to the owner. The caller has already checked the size. */
export async function sendFileToOwnerEmail(ticId: string, file: { file: { name: string; path: string }; bytes: Buffer; mime: string }, options: Partial<EmailDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const stored = await readStored(ticId);
  const password = stored ? await deps.keychain.get(EMAIL_ACCOUNT).catch(() => null) : null;
  if (!stored || !password) return false;
  const config = toConfig(stored);
  try {
    const transport = await deps.transport(config, password);
    try {
      const info = await transport.sendMail({
        from: config.address,
        to: config.ownerAddresses[0]!,
        subject: cleanLine(`Tic: ${file.file.name}`, 200) || 'Tic file',
        text: 'Tic sent a file. It is attached.',
        html: '<p>Tic sent a file. It is attached.</p>',
        attachments: [{ filename: file.file.name, content: file.bytes, contentType: file.mime }],
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
      // The Message-ID the mail went out with: a reply that names it in In-Reply-To is about this picture.
      const id = info?.messageId?.match(/<[^<>\s]{1,300}>/)?.[0];
      if (id) await recordSentPicture(ticId, { channel: 'email', chat: config.ownerAddresses[0]!.toLowerCase(), messageId: id, path: file.file.path, name: file.file.name }).catch(() => undefined);
    } finally {
      transport.close();
    }
    return true;
  } catch {
    return false;
  }
}
