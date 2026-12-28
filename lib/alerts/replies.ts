import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { processShared } from '@/lib/processShared';
import { alertsFolder } from './settings';

/**
 * Answers sent back by email or from ntfy. Each alert that can be answered carries its own code, made for one request of one run. A
 * code works once, for 24 hours. A code for a live run is kept in memory only, because a restart ends the run and its request.
 * A code for a question or a follow-up is also kept on disk, since the conversation it goes on from is still there afterwards.
 */
export const REPLY_CODE_MS = 24 * 60 * 60_000;
export const REPLY_MARKER = 'Reply above this line';
/** Marks Codoptic's own mail, so an alert that lands in the same mailbox is never read as an answer. */
export const ALERT_HEADER = 'X-Codoptic-Alert';
const MAX_OPEN = 200;
const codesFile = () => path.join(alertsFolder(), 'replies.json');

export interface ReplyTarget {
  /** run: a live run. question: a run that ended on a question. followUp: a finished run its conversation can go on from. review: proposed changes to keep or drop. */
  kind: 'run' | 'question' | 'followUp' | 'review' | 'test';
  runId: string;
  /** Set for a question and a follow-up: the conversation they belong to. */
  sessionId?: string;
  questionId?: string;
  /** Someone is being waited for: words without a code answer this before anything else. */
  waiting?: boolean;
  /** The one request a yes or no answers. Absent on an alert that can only be stopped or instructed. */
  toolCallId?: string;
  expiresAt: number;
}

const open = processShared('alerts.replyCodes', () => new Map<string, ReplyTarget>());

/** 80 random bits, in letters that survive being read aloud or retyped. */
function newCode(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bytes = randomBytes(16);
  return Array.from(bytes, (byte) => alphabet[byte & 31]).join('').replace(/(.{4})(?!$)/g, '$1-');
}

export function openReplyCode(target: Omit<ReplyTarget, 'expiresAt'>, now = Date.now()): string {
  dropExpired(now);
  while (open.size >= MAX_OPEN) open.delete(open.keys().next().value as string);
  const code = newCode();
  open.set(code, { ...target, expiresAt: now + REPLY_CODE_MS });
  keep();
  return code;
}

function dropExpired(now: number): void {
  for (const [code, target] of open) if (target.expiresAt <= now) open.delete(code);
}

const kept = processShared('alerts.keptCodes', () => ({ written: '[]', saving: Promise.resolve() }));
const outlivesRestart = (target: ReplyTarget) => target.kind === 'question' || target.kind === 'followUp' || target.kind === 'review';

/** Writes the codes that outlive a restart, when they have changed. The file sits with the alert secrets, which the agent may not read. */
function keep(): void {
  const next = JSON.stringify([...open].filter(([, target]) => outlivesRestart(target)));
  if (next === kept.written) return;
  kept.written = next;
  const file = codesFile();
  kept.saving = kept.saving
    .then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFileAtomic(file, next, 0o600);
    })
    .catch((error: unknown) => console.error('[alerts] reply codes were not saved', error instanceof Error ? error.message : error));
}

/** Resolves when every change so far is on disk. */
export const replyCodesSaved = (): Promise<void> => kept.saving;

const KeptSchema = z.array(z.tuple([z.string(), z.object({ kind: z.enum(['question', 'followUp', 'review']), runId: z.string(), sessionId: z.string().optional(), questionId: z.string().optional(), waiting: z.boolean().optional(), expiresAt: z.number() })]));

/**
 * At start: takes back the codes the last process left. Returns how many can still be answered, and when they last changed: an
 * answer sent after that, while nothing was listening, has not been read yet.
 */
export async function restoreReplyCodes(now = Date.now()): Promise<{ count: number; changedAt: number }> {
  const changedAt = await fs.stat(codesFile()).then((stat) => stat.mtimeMs, () => now);
  const text = await fs.readFile(codesFile(), 'utf8').catch(() => '[]');
  let found: z.infer<typeof KeptSchema> = [];
  try {
    found = KeptSchema.parse(JSON.parse(text));
  } catch {
    // A damaged file only means those questions are answered in the app.
  }
  for (const [code, target] of found) if (target.expiresAt > now && !open.has(code)) open.set(code, target);
  keep();
  return { count: open.size, changedAt };
}

/**
 * What words sent without a code could answer, newest first: what is waiting, or, when nothing is, the newest message of
 * each conversation. Only a single one may be taken as meant. The newest of several used to be, and a follow-up for one
 * project went to a run in another (QA2, tester 2).
 */
export function replyCandidates(now = Date.now()): string[] {
  dropExpired(now);
  const all = [...open].filter(([, target]) => target.kind !== 'test').reverse();
  const waiting = all.filter(([, target]) => target.waiting);
  if (waiting.length) return waiting.map(([code]) => code);
  const seen = new Set<string>();
  return all.flatMap(([code, target]) => {
    const conversation = target.sessionId ?? target.runId;
    if (seen.has(conversation)) return [];
    seen.add(conversation);
    return [code];
  });
}

/** The one thing words without a code can mean. Null when there is none, or more than one. */
export function soleReplyCode(now = Date.now()): string | null {
  const found = replyCandidates(now);
  return found.length === 1 ? found[0]! : null;
}

/** Closes every code of a run: it moved on, or the person answered at the desk. */
export function dropReplyCodes(match: (target: ReplyTarget) => boolean): void {
  for (const [code, target] of open) if (match(target)) open.delete(code);
  keep();
}

export function openReplyCodes(now = Date.now()): string[] {
  dropExpired(now);
  return [...open.keys()];
}

/** What a code is for, without using it up. */
export function peekReplyCode(code: string, now = Date.now()): ReplyTarget | null {
  dropExpired(now);
  return open.get(code) ?? null;
}

/**
 * Whether a reply sent at `sentAt` (ms) predates the code, so it cannot be an answer to it: a replayed word, or one meant for
 * an earlier request. A reply can only answer a request the person had already been shown.
 */
/** ntfy's clock and this Mac's are not the same clock. */
const CLOCK_SLACK_MS = 60_000;

export function sentBeforeOpened(target: ReplyTarget, sentAt: number): boolean {
  return sentAt < target.expiresAt - REPLY_CODE_MS - CLOCK_SLACK_MS;
}

/** Uses the code up and returns what it was for. A second reply finds nothing. */
export function takeReplyCode(code: string, now = Date.now()): ReplyTarget | null {
  dropExpired(now);
  const target = open.get(code) ?? null;
  open.delete(code);
  keep();
  return target;
}

/** For tests: forgets the codes in memory, as a restart does. The file stays. */
export function resetReplyCodes(): void {
  open.clear();
  kept.written = '[]';
}

export interface IncomingMail {
  /** The raw header block. */
  headers: string;
  /** The plain-text part. */
  text: string;
  /** Gmail's labels, when the server has them. */
  labels?: ReadonlySet<string>;
}

interface Header {
  name: string;
  value: string;
}

export function parseHeaders(raw: string): Header[] {
  return raw
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .flatMap((line) => {
      const at = line.indexOf(':');
      return at > 0 ? [{ name: line.slice(0, at).trim().toLowerCase(), value: line.slice(at + 1).trim() }] : [];
    });
}

/** The one address in a From header, or null when there is none or more than one. */
export function senderAddress(value: string): string | null {
  const unquoted = value.replace(/"(?:[^"\\]|\\.)*"/g, '');
  const angled = [...unquoted.matchAll(/<([^<>]*)>/g)].map((match) => match[1]!.trim());
  const address = angled.length ? (angled.length === 1 ? angled[0]! : '') : unquoted.trim();
  return /^[^\s@,<>;:]+@[^\s@,<>;:]+$/.test(address) ? address.toLowerCase() : null;
}

/** The domains a mailbox's own server signs its checks with. */
function checkedBy(imapHost: string): string[] {
  const domain = imapHost.toLowerCase().split('.').slice(-2).join('.');
  return domain === 'gmail.com' ? ['google.com'] : domain === 'office365.com' ? ['outlook.com', 'office365.com'] : [domain];
}

/**
 * Whether this mail really came from the person. The From line alone proves nothing: the receiving server must have
 * confirmed the sender's domain (DMARC), or, for a person who writes from the same mailbox, the mail must be in that
 * mailbox's own Sent mail.
 */
export function isFromOwner(mail: IncomingMail, owner: string, account: { user: string; imapHost: string }): boolean {
  const headers = parseHeaders(mail.headers);
  const from = headers.filter((header) => header.name === 'from');
  const address = from.length === 1 ? senderAddress(from[0]!.value) : null;
  if (!address || address !== owner.trim().toLowerCase()) return false;
  if (address === account.user.trim().toLowerCase() && mail.labels?.has('\\Sent')) return true;
  const domain = address.split('@')[1]!;
  const trusted = checkedBy(account.imapHost);
  // Only the newest stamp counts. The mailbox's own server adds its result on top, so one further down came with the mail
  // and may have been written by the sender.
  const results = headers.find((header) => header.name === 'authentication-results');
  const server = results?.value.split(';')[0]!.trim().split(/\s/)[0]!.toLowerCase();
  if (!results || !trusted.some((name) => server === name || server!.endsWith(`.${name}`))) return false;
  const dmarc = results.value.split(';').map((part) => part.trim()).find((part) => /^dmarc=/i.test(part));
  return Boolean(dmarc && /^dmarc=pass\b/i.test(dmarc) && dmarc.toLowerCase().includes(`header.from=${domain}`));
}

/** A header's "=?charset?B|Q?...?=" words as text. */
const decodeWords = (value: string) =>
  value
    .replace(/\?=\s+(?==\?)/g, '?=')
    .replace(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi, (_, charset: string, kind: string, text: string) => {
      const bytes =
        kind.toLowerCase() === 'b'
          ? Buffer.from(text, 'base64')
          : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1');
      try {
        return new TextDecoder(charset.split('*')[0]).decode(bytes);
      } catch {
        return bytes.toString('latin1');
      }
    });

/** The Message-ID every alert email carries, so mail that follows one is known even when its subject has no code. */
const ALERT_MESSAGE_ID = /<codoptic-alert\.[0-9a-f]{24}@[^<>\s]+>/i;

export function newAlertMessageId(mailUser: string): string {
  const domain = /@([A-Za-z0-9.-]+)$/.exec(mailUser.trim())?.[1] ?? 'codoptic.invalid';
  return `<codoptic-alert.${randomBytes(12).toString('hex')}@${domain}>`;
}

const SUBJECT_CODE = /\s*\[Codoptic [0-9A-Z]{4}(-[0-9A-Z]{4}){3}\]/i;
const FORWARD = /^\s*fwd?\s*:/i;
/** A forward, or a reply within the talk a forward started. */
const FORWARDED_TALK = /^\s*(re\s*:\s*)*fwd?\s*:/i;

const subjectOf = (headers: Header[]) => decodeWords(headers.find((header) => header.name === 'subject')?.value ?? '');

/** A forwarded message: the person is showing it to someone, and nothing in it is an answer. */
export const isForward = (headersText: string): boolean => FORWARD.test(subjectOf(parseHeaders(headersText)));

/**
 * A reply to an alert, which nothing but the alert watcher should act on: its subject still carries the alert's one-time
 * code, or it follows an alert's Message-ID (alerts with no code, such as confirmations). A forwarded alert is not a reply,
 * and the talk that follows one still names the alert, so its headers alone do not count.
 */
export function answersAlert(headers: Header[]): boolean {
  const subject = subjectOf(headers);
  if (FORWARD.test(subject)) return false;
  if (SUBJECT_CODE.test(subject)) return true;
  return !FORWARDED_TALK.test(subject) && headers.some(({ name, value }) => (name === 'in-reply-to' || name === 'references') && ALERT_MESSAGE_ID.test(value));
}

/** The subject without a reply code, for mail about an alert that must not be able to answer it. */
export function withoutAlertCode(subject: string): string {
  const plain = decodeWords(subject);
  return SUBJECT_CODE.test(plain) ? plain.replace(new RegExp(SUBJECT_CODE, 'gi'), '') : subject;
}

/** Holiday notices and other automatic mail, and Codoptic's own alerts. None of them is an answer. */
export function isAutomatic(headersText: string): boolean {
  return parseHeaders(headersText).some(
    ({ name, value }) =>
      name === ALERT_HEADER.toLowerCase() ||
      (name === 'auto-submitted' && value.toLowerCase() !== 'no') ||
      name === 'x-autoreply' || name === 'x-autorespond' ||
      (name === 'precedence' && /^(bulk|junk|list|auto_reply)$/i.test(value)),
  );
}

export type ReplyInstruction = { type: 'approve' } | { type: 'decline' } | { type: 'stop' } | { type: 'instruct'; text: string };
export type ReplyAction = ReplyInstruction | { type: 'empty' } | { type: 'unclear' };

/** Where the quoted alert starts: a `>` line, the alert's own marker, a signature line, or Outlook's header block. */
function isQuoteStart(lines: string[], index: number): boolean {
  const line = lines[index]!;
  if (line.startsWith('>') || line.includes(REPLY_MARKER) || /^-- ?$/.test(line) || /^_{5,}\s*$/.test(line)) return true;
  return /^\*?From:/.test(line) && lines.slice(index, index + 8).some((next) => next.includes('[Codoptic '));
}

const dropBlankEnd = (lines: string[]): string[] => {
  let end = lines.length;
  while (end > 0 && !lines[end - 1]!.trim()) end -= 1;
  return lines.slice(0, end);
};

/** The person's own words: everything above the quoted alert, without the line their mail program adds. */
export function replyText(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const end = lines.findIndex((_, index) => isQuoteStart(lines, index));
  let own = dropBlankEnd(end < 0 ? lines : lines.slice(0, end));
  // "On Friday, Codoptic <me@example.com> wrote:" sits over the quote, sometimes wrapped onto a second line.
  if (end >= 0 && own.at(-1)?.trim().endsWith(':')) {
    const wrapped = !own.at(-1)!.includes('@') && Boolean(own.at(-2)?.includes('@'));
    if (wrapped || own.at(-1)!.includes('@')) own = dropBlankEnd(own.slice(0, wrapped ? -2 : -1));
  }
  // Phones sign mail by themselves: "Sent from my iPhone", "Get Outlook for iOS".
  if (own.length > 1 && /^(Sent from |Get Outlook for )/i.test(own.at(-1)!.trim())) own = dropBlankEnd(own.slice(0, -1));
  return own.join('\n').trim();
}

/**
 * The alert names three one-word answers, and only a reply that is exactly one of them is that answer. "Approve" with more
 * written under it could mean either thing, so nothing is done and the person is asked. Any other reply is an instruction.
 */
export function readAction(own: string): ReplyAction {
  const answer = (value: string) => {
    const word = value.replace(/[.!\s]+$/, '').trim().toUpperCase();
    return word === 'APPROVE' || word === 'DECLINE' || word === 'STOP' ? (word.toLowerCase() as 'approve' | 'decline' | 'stop') : null;
  };
  if (!own.trim()) return { type: 'empty' };
  const whole = answer(own);
  if (whole) return { type: whole };
  if (answer(own.trim().split('\n')[0]!)) return { type: 'unclear' };
  return { type: 'instruct', text: own.slice(0, 8_000) };
}
