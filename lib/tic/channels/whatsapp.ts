/**
 * Tic's WhatsApp channel: one linked device, with the person's own current number, through the unofficial WhatsApp Web protocol.
 * Tic reads and answers only the person's own "Message yourself" chat. Every other chat, group, status, broadcast and newsletter
 * is dropped before anything is stored, logged or passed to a model, and the send function refuses any destination but the
 * person's own chat. Tic's own answers come back to that chat as "from me", so the ids Tic sent are kept and skipped.
 *
 * WhatsApp can restrict or ban a number for using an unofficial client. The settings page says so before the device is linked.
 * The socket is injected: production opens the library, tests give a fake, and no test opens a real connection.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { toDataURL } from 'qrcode';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { messagePieces, type MessagePiece } from '@/lib/outbound/diagramImage';
import { ask, answer as answerApproval, channelMessage } from '../service';
import { closeOpen, openMessage, queuedOpenKey, takeCutOff, trackReply } from '../openMessages';
import { registerChannelSender } from '../channelReplies';
import { takeJobNotices } from '../jobs';
import { registerProgressPort } from '../jobProgress';
import { readSettings, saveSettings } from '../settings';
import { readState, ticFolder } from '../store';
import type { Approval, Entry } from '../types';
import { shared } from '../shared';
import { keyStore, loadCredentials, saveCredentials, whatsAppFolder, wipeCredentials } from './whatsappAuth';
import { WHATSAPP_PIECE, splitWhatsApp, toWhatsApp } from './whatsappFormat';
import { takeWhatsAppFile, type Transcriber, type WhatsAppFile } from './whatsappMedia';
import type { Describe } from '../attachments';
import { pictureForReply, recordSentPicture, replyContext } from '../pictureReplies';
import { noteChannelState } from './outage';

export const WHATSAPP_ACCOUNT = 'tic-whatsapp-linked-device';
const BACKOFF_START_MS = 2_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** A connection that lasted this long resets the wait before the next try. */
const STABLE_MS = 60_000;
/** Message ids already handled, and ids Tic sent, are remembered this many in all. */
const SEEN_KEPT = 200;
const SENT_KEPT = 200;
/** A piece that fails for a dropped connection is tried again this many times in all. */
const SEND_TRIES = 3;
const SEND_WAIT_MS = 2_000;
const CUT_SHORT = 'Tic’s reply was cut short. Ask again for the rest.';
const NOT_SENT = 'Tic could not send its reply. Ask again in a moment.';
const INTERRUPTED = 'Tic restarted while working on your last message. Send it again if you still need it.';
const UNHANDLED = 'That message could not be handled. Send it again in a moment.';
const NOTHING_HEARD = 'I can read text, photos, PDFs, text files and voice notes. Other kinds of message are not read yet.';
const RELINK = 'WhatsApp removed this linked device. Link again to use Tic here.';
const REPLACED = 'Another WhatsApp session took over this link. Link again to use Tic here.';
const REFUSED = 'WhatsApp refused this linked device, so Tic has stopped. Link again later.';
/** Yes or no to one waiting approval, by its id. Only the owner's own plain words count (never forwarded ones). */
const APPROVAL_REPLY = /^(yes|no)\s+([a-z]+_[a-z0-9_-]{1,80})$/i;

// WhatsApp's disconnect codes, as the library reports them.
const RESTART_REQUIRED = 515;
const LOGGED_OUT = 401;
const CONNECTION_REPLACED = 440;
const FORBIDDEN = 403;

export type WhatsAppState = 'off' | 'linking' | 'running' | 'offline' | 'relink' | 'refused' | 'stopped';

export interface WhatsAppStatus {
  /** This Mac holds a linked device and it is switched on for Tic. The number is never returned. */
  linked: boolean;
  state: WhatsAppState;
  /** The QR code to scan, as an image address, while linking. */
  qr?: string;
  lastError?: string;
}

type Obj = Record<string, unknown>;
interface Creds { account?: unknown; registered?: boolean; me?: { id?: string; lid?: string }; [key: string]: unknown }
interface WAMessage { key?: { remoteJid?: string | null; fromMe?: boolean | null; id?: string | null }; message?: Obj | null; messageTimestamp?: unknown }
interface Upsert { messages?: WAMessage[]; type?: string }
interface ConnectionUpdate { connection?: string; qr?: string; lastDisconnect?: { error?: { output?: { statusCode?: number } } } }

/** The part of the library's connection this channel uses. Tests give a fake with the same shape. */
export interface WhatsAppSocket {
  ev: { on(event: string, listener: (data: unknown) => void): void };
  user?: { id?: string; lid?: string };
  sendMessage(jid: string, content: Obj, options?: { messageId?: string }): Promise<unknown>;
  logout(): Promise<void>;
  end(error?: unknown): void;
  updateMediaMessage?: (message: unknown) => Promise<unknown>;
}

/** Everything the channel reaches out to. Tests replace these; production uses the real ones. */
export interface WhatsAppDeps {
  now: () => number;
  /** Waits for ms unless the signal aborts first. Resolves either way. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  ask: typeof ask;
  answer: typeof answerApproval;
  /** Where the linked device is kept. Read when used. */
  authDir: () => string;
  /** Fresh credentials for a new link. */
  freshCredentials: () => Promise<Creds>;
  /** Opens a connection with these credentials. Production uses the library. */
  open: (auth: { creds: Creds; keys: ReturnType<typeof keyStore> }) => Promise<WhatsAppSocket>;
  /** Downloads and decrypts one message's file through the connection. */
  download: (message: WAMessage, sock: WhatsAppSocket) => Promise<Buffer>;
  /** Turns the QR text into an image address. */
  qrImage: (text: string) => Promise<string>;
  /** Cuts a reply into words and diagram pictures. Left out in production, so the real drawing is used. */
  pieces?: (markdown: string) => Promise<MessagePiece[]>;
  media?: { describe?: Describe; transcribe?: Transcriber };
}

/** A live, linked connection: the one place Tic reads from and writes to. */
interface Link { sock: WhatsAppSocket; jid: string; selfIds: Set<string> }
export type WhatsAppLink = Link;
interface Seen { ids: string[] }

const statusByTic = shared('whatsapp.status', () => new Map<string, { state: WhatsAppState; qr?: string; lastError?: string }>());
const loops = shared('whatsapp.loops', () => new Map<string, { stop: () => void }>());
const links = shared('whatsapp.links', () => new Map<string, Link>());
const queues = shared('whatsapp.queues', () => new Map<string, Promise<void>>());

const silent = {
  level: 'silent',
  child() { return silent; },
  trace() { /* the library's logs are not kept */ },
  debug() { /* not kept */ },
  info() { /* not kept */ },
  warn() { /* not kept */ },
  error() { /* not kept */ },
};

/** The library, loaded only when a real connection is made. */
async function openLibrary(auth: { creds: Creds; keys: ReturnType<typeof keyStore> }): Promise<WhatsAppSocket> {
  const baileys = await import('baileys');
  const { version } = await baileys.fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  const sock = baileys.makeWASocket({
    // The key store reads and writes the same files as before; the library's types are wider than what is passed.
    auth: { creds: auth.creds, keys: baileys.makeCacheableSignalKeyStore(auth.keys as never, silent) },
    ...(version ? { version } : {}),
    logger: silent,
    browser: ['Codoptic', 'Desktop', '1.0'],
    printQRInTerminal: false,
    // Never shown as online, never asked for history, never marked read.
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined,
  } as never);
  return sock as unknown as WhatsAppSocket;
}

const defaults = (): WhatsAppDeps => ({
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  }),
  ask,
  answer: answerApproval,
  authDir: whatsAppFolder,
  freshCredentials: async () => (await import('baileys')).initAuthCreds() as unknown as Creds,
  open: openLibrary,
  download: async (message, sock) => {
    const baileys = await import('baileys');
    return (await baileys.downloadMediaMessage(message as never, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage, logger: silent } as never)) as Buffer;
  },
  qrImage: (text) => toDataURL(text, { margin: 1, width: 240 }),
});

const withDeps = (overrides: Partial<WhatsAppDeps> = {}): WhatsAppDeps => ({ ...defaults(), ...overrides });

const setStatus = (ticId: string, change: Partial<{ state: WhatsAppState; qr?: string; lastError?: string }>) => {
  statusByTic.set(ticId, { state: 'off', ...statusByTic.get(ticId), ...change });
  void noteChannelState(ticId, 'whatsapp', change.state, change.lastError);
};

/** The number part and the device part of an id, with the device removed: 123:4@s.whatsapp.net is 123@s.whatsapp.net. */
const bare = (jid: string): string => jid.replace(/:\d+(?=@)/, '');

const seenFile = (ticId: string) => path.join(ticFolder(ticId), 'whatsapp-seen.json');
const sentFile = (ticId: string) => path.join(ticFolder(ticId), 'whatsapp-sent.json');
const linkedFile = (ticId: string) => path.join(ticFolder(ticId), 'whatsapp-linked.json');
/** Clocks of the phone and this Mac may differ by this much. */
const CLOCK_SLACK_MS = 60_000;

async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, `${JSON.stringify(value)}\n`, 0o600);
}

/** Remembers an id Tic is about to send, before the send, so its echo is known when it comes back. */
async function rememberSent(ticId: string, id: string): Promise<void> {
  const ids = (await readJsonFile<{ ids: string[] }>(sentFile(ticId)))?.ids ?? [];
  await writeJsonFile(sentFile(ticId), { ids: [...ids, id].slice(-SENT_KEPT) });
}

async function wasSentByTic(ticId: string, id: string): Promise<boolean> {
  return ((await readJsonFile<{ ids: string[] }>(sentFile(ticId)))?.ids ?? []).includes(id);
}

/**
 * Claims a message before it is answered, on disk, so a restart does not answer it again. 'interrupted' is one Tic stopped in the
 * middle of: it is not run again, and the owner is told. Telegram works the same way with its updates.
 */
/** Takes a message once: seen before, it is skipped. Its answer is open until it is sent (openMessages.ts). */
async function claimMessage(ticId: string, id: string, remote: string): Promise<'new' | 'done'> {
  const saved = await readJsonFile<Seen>(seenFile(ticId));
  const seen = saved?.ids ?? [];
  if (seen.includes(id)) return 'done';
  await writeJsonFile(seenFile(ticId), { ids: [...seen, id].slice(-SEEN_KEPT) } satisfies Seen);
  await openMessage(ticId, { key: `wa:${id}`, channel: 'whatsapp', target: remote, at: Date.now() });
  return 'new';
}

async function closeMessage(ticId: string, id: string): Promise<void> {
  await closeOpen(ticId, `wa:${id}`);
}

const asObj = (value: unknown): Obj | undefined => (value && typeof value === 'object' ? (value as Obj) : undefined);
const asText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
/** A file size comes as a number or as the library's 64-bit integer, which has toNumber. */
const asSize = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value;
  const long = asObj(value);
  return typeof long?.toNumber === 'function' ? (long.toNumber as () => number)() : undefined;
};

/** Wrappers WhatsApp puts round a message (disappearing, view once, captions on documents, edits). */
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
function unwrap(message: Obj | null | undefined): Obj | undefined {
  let current = asObj(message);
  for (let depth = 0; current && depth < 4; depth++) {
    const inner = WRAPPERS.map((key) => asObj(asObj(current?.[key])?.message)).find(Boolean);
    if (!inner) break;
    current = inner;
  }
  return current;
}

/** Protocol messages, reactions and key exchanges carry no words for Tic: they are dropped without a reply. */
const QUIET = new Set(['protocolMessage', 'reactionMessage', 'encReactionMessage', 'senderKeyDistributionMessage', 'pollUpdateMessage', 'messageContextInfo', 'keepInChatMessage', 'pinInChatMessage']);

function fileOf(content: Obj): { file: WhatsAppFile; caption: string } | null {
  const picture = asObj(content.imageMessage);
  if (picture) return { file: { kind: 'picture', mimetype: asText(picture.mimetype), size: asSize(picture.fileLength) }, caption: asText(picture.caption) ?? '' };
  const document = asObj(content.documentMessage);
  if (document) return { file: { kind: 'document', mimetype: asText(document.mimetype), fileName: asText(document.fileName), size: asSize(document.fileLength) }, caption: asText(document.caption) ?? '' };
  const audio = asObj(content.audioMessage);
  if (audio) return { file: { kind: 'voice', mimetype: asText(audio.mimetype), size: asSize(audio.fileLength) }, caption: '' };
  return null;
}

function textOf(content: Obj): string | undefined {
  return asText(content.conversation) ?? asText(asObj(content.extendedTextMessage)?.text);
}

/** One outcome of a single send: sent, failed for good, or not sent because the device was unlinked or switched off meanwhile. */
type Sent = 'sent' | 'failed' | 'gated';

/** Raised, and never retried, when a send is asked to go anywhere but the owner's own chat. */
class NotOwnChat extends Error {}

/**
 * The only place a message leaves for WhatsApp. It refuses any destination that is not the person's own number or own linked
 * identity, so no bug or prompt can message someone else.
 */
export async function sendToOwn(link: Link, jid: string, content: Obj, messageId: string): Promise<string> {
  if (!link.selfIds.has(bare(jid))) throw new NotOwnChat('Tic only writes to the owner’s own chat.');
  const sent = (await link.sock.sendMessage(jid, content, { messageId })) as { key?: { id?: string } } | undefined;
  // The id WhatsApp gives the message: a reply that quotes it is about this message.
  return sent?.key?.id ?? messageId;
}

/** The text of the message this one quotes, if it quotes a text message: a reply to a question quotes the question. */
function quotedTextOf(content: Obj): string | undefined {
  for (const value of Object.values(content)) {
    const quoted = asObj(asObj(asObj(value)?.contextInfo)?.quotedMessage);
    if (!quoted) continue;
    const text = quoted.conversation ?? asObj(quoted.extendedTextMessage)?.text;
    if (typeof text === 'string') return text;
  }
  return undefined;
}

/** The id of the message this one quotes, if it quotes one. */
function quotedIdOf(content: Obj): string | undefined {
  return Object.values(content).map((value) => asObj(asObj(value)?.contextInfo)?.stanzaId).find((id): id is string => typeof id === 'string');
}

const newMessageId = () => `3EB0${randomBytes(8).toString('hex').toUpperCase()}`;

/** True only while this link is still the live one and the person's WhatsApp is still switched on for Tic. */
async function stillLinked(ticId: string, link: Link): Promise<boolean> {
  return links.get(ticId) === link && (await readSettings(ticId)).whatsapp?.on === true;
}

async function sendContent(ticId: string, link: Link, deps: WhatsAppDeps, content: Obj): Promise<Sent> {
  for (let attempt = 1; attempt <= SEND_TRIES; attempt++) {
    if (!(await stillLinked(ticId, link))) return 'gated';
    const id = newMessageId();
    // Remembered before the send, so the echo that comes back as "from me" is never answered.
    await rememberSent(ticId, id);
    try {
      await sendToOwn(link, link.jid, content, id);
      return 'sent';
    } catch (error) {
      if (error instanceof NotOwnChat) return 'failed';
      if (attempt < SEND_TRIES) await deps.sleep(SEND_WAIT_MS * attempt);
    }
  }
  return 'failed';
}

/** Sends pieces in order. A piece refused for good stops the rest, and the person is told in words that it stopped. */
async function sendParts(ticId: string, link: Link, deps: WhatsAppDeps, parts: string[]): Promise<boolean> {
  const pieces = parts.filter((part) => part.trim());
  for (let i = 0; i < pieces.length; i++) {
    const outcome = await sendContent(ticId, link, deps, { text: pieces[i] });
    if (outcome === 'sent') continue;
    if (outcome === 'gated') return false;
    await sendContent(ticId, link, deps, { text: i > 0 ? CUT_SHORT : NOT_SENT });
    return false;
  }
  return true;
}

/** A reply as WhatsApp text, with a diagram sent as a picture in its place. Returns false when it did not all go. */
async function sendText(ticId: string, link: Link, deps: WhatsAppDeps, markdown: string): Promise<boolean> {
  const pieces = await (deps.pieces ?? messagePieces)(markdown || ' ');
  for (const piece of pieces) {
    if (piece.kind === 'diagram') {
      const picture = await sendContent(ticId, link, deps, { image: piece.png, mimetype: 'image/png' });
      if (picture === 'sent') continue;
      if (picture === 'gated') return false;
      // The picture did not go: its source goes in its place, so nothing is lost.
      if (!(await sendParts(ticId, link, deps, splitWhatsApp(`\`\`\`mermaid\n${piece.source}\n\`\`\``, WHATSAPP_PIECE)))) return false;
      continue;
    }
    if (!(await sendParts(ticId, link, deps, splitWhatsApp(toWhatsApp(piece.source), WHATSAPP_PIECE)))) return false;
  }
  return true;
}

/** Approvals asked for by this reply: shown as written, with the words to answer them. */
async function sendApprovals(ticId: string, link: Link, deps: WhatsAppDeps, started: number): Promise<void> {
  const waiting = (await readState(ticId)).approvals.filter((item: Approval) => item.status === 'waiting' && item.createdAt >= started);
  for (const item of waiting) {
    const preview = item.preview.replaceAll('```', "'''");
    await sendText(ticId, link, deps, `Waiting for your yes:\n\`\`\`\n${preview}\n\`\`\`\nReply "yes ${item.id}" to approve, or "no ${item.id}" to decline.`);
  }
}

/** One message from the owner's own chat: a file, or words. Replies are sent back to the same chat. */
/** A reply still being made after the message was dispatched. The queue moves on, so a stop sent meanwhile is read at once. */
interface Delivery { delivery: Promise<void> }

async function answerMessage(ticId: string, link: Link, message: WAMessage, deps: WhatsAppDeps): Promise<Delivery | undefined> {
  const content = unwrap(message.message);
  if (!content) return;
  const keys = Object.keys(content).filter((key) => key !== 'messageContextInfo');
  if (keys.length && keys.every((key) => QUIET.has(key))) return;
  // A forwarded message holds words someone else wrote.
  const forwarded = Object.values(content).some((value) => asObj(asObj(value)?.contextInfo)?.isForwarded === true);
  const started = deps.now();

  let body: string;
  let facts: { private?: boolean; untrusted?: boolean };
  const attached = fileOf(content);
  if (attached) {
    const outcome = await takeWhatsAppFile(attached.file, attached.caption, {
      ticId,
      untrusted: forwarded,
      download: () => deps.download(message, link.sock),
      describe: deps.media?.describe,
      transcribe: deps.media?.transcribe,
    });
    if (outcome.kind === 'reply') {
      await sendText(ticId, link, deps, outcome.text);
      return;
    }
    body = outcome.text;
    facts = outcome.facts;
  } else {
    body = (textOf(content) ?? '').trim();
    if (!body) {
      await sendText(ticId, link, deps, NOTHING_HEARD);
      return;
    }
    facts = forwarded ? { untrusted: true } : {};
    const decision = forwarded ? null : APPROVAL_REPLY.exec(body);
    if (decision) {
      const yes = decision[1]!.toLowerCase() === 'yes';
      // The same check as the other channels: the approval must still be waiting, and it runs only as it was shown.
      const result = await deps.answer(ticId, decision[2]!, yes, false, 'whatsapp');
      await sendText(ticId, link, deps, result.ok ? (yes ? 'Approved. Tic is doing it now.' : 'Declined. Tic will not do it.') : (result.why ?? 'That was already answered.'));
      return;
    }
  }

  // A reply that quotes a picture Tic sent is about that picture: Tic is told which one, beside the person's words.
  const about = await pictureForReply(ticId, 'whatsapp', bare(message.key?.remoteJid ?? ''), quotedIdOf(content));
  // A stop or a change of direction is read now; the reply is sent when it is ready.
  const quoted = quotedTextOf(content);
  const handled = await channelMessage(ticId, body.slice(0, 20_000), 'whatsapp', facts, { sayFailure: true, openKey: `wa:${message.key?.id}`, ...(quoted ? { quoted } : {}), ...(about ? { about: replyContext(about) } : {}) }, deps.ask);
  if (handled.text) await sendText(ticId, link, deps, handled.text);
  if (!handled.reply) return undefined;
  return { delivery: deliverReply(ticId, link, deps, handled.reply, started) };
}

/** Sends the reply once it is ready, then the approvals it asked for. */
async function deliverReply(ticId: string, link: Link, deps: WhatsAppDeps, replied: Promise<Entry | null>, started: number): Promise<void> {
  const reply = await replied;
  if (reply?.text) await sendText(ticId, link, deps, reply.text);
  await sendApprovals(ticId, link, deps, started);
}

/**
 * Messages open when the last process ended are said to be cut off, once, as soon as WhatsApp connects (openMessages.ts).
 * Queued ones are answered as usual, and are not reported.
 */
async function reportCutOffOnce(ticId: string, link: Link, deps: WhatsAppDeps): Promise<void> {
  const cutOff = await takeCutOff(ticId, 'whatsapp', (key) => queuedOpenKey(ticId, key)).catch(() => []);
  for (let index = 0; index < cutOff.length; index += 1) await sendText(ticId, link, deps, INTERRUPTED).catch(() => false);
  // One notice per job cut off by a restart. WhatsApp has no buttons here, so the words say how to continue (jobs.ts).
  for (const notice of await takeJobNotices(ticId, 'whatsapp').catch(() => [])) await sendText(ticId, link, deps, notice.text).catch(() => false);
}

/** Handles a batch from the library. Only the owner's own chat is read; anything else is dropped before it is looked at. */
async function onMessages(ticId: string, link: Link, upsert: Upsert, deps: WhatsAppDeps): Promise<void> {
  const linkedAt = (await readJsonFile<{ at: number }>(linkedFile(ticId)))?.at ?? 0;
  for (const message of upsert.messages ?? []) {
    const remote = message.key?.remoteJid;
    const id = message.key?.id;
    // Both must hold: the person's own chat, and a message from their own account.
    if (!remote || !id || !link.selfIds.has(bare(remote)) || message.key?.fromMe !== true) continue;
    // Notes already in that chat before it was linked are not requests to Tic.
    const at = asSize(message.messageTimestamp);
    if (at !== undefined && at * 1000 < linkedAt - CLOCK_SLACK_MS) continue;
    if (await wasSentByTic(ticId, id)) continue;
    const claim = await claimMessage(ticId, id, remote);
    if (claim === 'done') continue;
    let delivery: Promise<void> | undefined;
    try {
      delivery = (await answerMessage(ticId, link, message, deps))?.delivery;
    } catch (error) {
      // One bad message must not stop the others; the error text is kept short and never shows a key.
      setStatus(ticId, { lastError: `A message could not be handled: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 120)}` });
      await sendText(ticId, link, deps, UNHANDLED).catch(() => false);
    }
    // A reply still being made closes the message when it is sent; a restart in the meantime says so once.
    if (delivery) {
      trackReply(ticId, delivery.catch(() => sendText(ticId, link, deps, UNHANDLED).catch(() => false)).then(() => closeMessage(ticId, id)));
    } else await closeMessage(ticId, id);
  }
}

function enqueue(ticId: string, work: () => Promise<void>): void {
  const previous = queues.get(ticId) ?? Promise.resolve();
  const next = previous.then(work).catch(() => undefined);
  queues.set(ticId, next);
}

/**
 * One connection, from open to close. Resolves with the library's disconnect code once it has closed (after any credentials it
 * was writing are saved), or with no code when this loop was stopped.
 */
function connectionOnce(ticId: string, sock: WhatsAppSocket, creds: Creds, dir: string, deps: WhatsAppDeps, signal: AbortSignal): Promise<{ code?: number }> {
  return new Promise((resolve) => {
    let saving: Promise<void> = Promise.resolve();
    let settled = false;
    const finish = (code?: number) => {
      if (settled) return;
      settled = true;
      if (links.get(ticId)?.sock === sock) links.delete(ticId);
      signal.removeEventListener('abort', onAbort);
      void saving.catch(() => undefined).then(() => resolve({ code }));
    };
    const onAbort = () => {
      try { sock.end(undefined); } catch { /* already closed */ }
      finish(undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    sock.ev.on('creds.update', (update) => {
      Object.assign(creds, asObj(update) ?? {});
      saving = saving.catch(() => undefined).then(() => saveCredentials(dir, creds));
    });
    sock.ev.on('connection.update', (data) => {
      const update = (asObj(data) ?? {}) as ConnectionUpdate;
      if (update.qr) {
        void deps.qrImage(update.qr).then((image) => {
          if (!links.has(ticId)) setStatus(ticId, { state: 'linking', qr: image });
        }).catch(() => undefined);
      }
      if (update.connection === 'open') {
        const id = sock.user?.id;
        if (!id) return;
        const jid = bare(id);
        const selfIds = new Set([jid, ...(sock.user?.lid ? [bare(sock.user.lid)] : [])]);
        // Usable only once the switch is saved, so the first answer is not refused for want of it.
        void saveSettings(ticId, { whatsapp: { on: true, jid } }).then(() => {
          if (settled) return;
          const link = { sock, jid, selfIds };
          links.set(ticId, link);
          setStatus(ticId, { state: 'running', qr: undefined, lastError: undefined });
          void reportCutOffOnce(ticId, link, deps);
          // A finished job's result goes to the owner's own chat, as an answer does (sendText).
          registerChannelSender('whatsapp', ticId, (_target, text) => sendText(ticId, link, deps, text).then(() => undefined));
          // A job's progress is one message in the owner's own chat, edited in place (Baileys edits a message by its key, jobProgress.ts).
          // WhatsApp has no buttons here, so the Stop words are in the line itself. Edits are kept five seconds apart.
          registerProgressPort('whatsapp', ticId, {
            gapMs: 5_000,
            send: async (_target, text) => {
              const id = newMessageId();
              await sendToOwn(link, link.jid, { text }, id);
              return JSON.stringify({ remoteJid: link.jid, fromMe: true, id });
            },
            edit: async (_target, ref, text) => {
              await sendToOwn(link, link.jid, { text, edit: JSON.parse(ref) as Obj }, newMessageId());
              return true;
            },
          });
        }).catch(() => setStatus(ticId, { state: 'offline', lastError: 'Tic could not save the WhatsApp settings. Tic will keep trying.' }));
      }
      if (update.connection === 'close') finish(update.lastDisconnect?.error?.output?.statusCode ?? 0);
    });
    sock.ev.on('messages.upsert', (data) => {
      const link = links.get(ticId);
      if (!link || link.sock !== sock) return;
      enqueue(ticId, () => onMessages(ticId, link, (asObj(data) ?? {}) as Upsert, deps));
    });
  });
}

function dropLink(ticId: string, sock: WhatsAppSocket): void {
  if (links.get(ticId)?.sock === sock) links.delete(ticId);
}

/**
 * Keeps the linked device connected for one Tic. Reconnects with a doubling wait, up to five minutes. A device that was removed
 * in WhatsApp, or replaced by another session, or refused, stops here: there is no retry loop, and the person is asked to link again.
 */
async function runLoop(ticId: string, deps: WhatsAppDeps, signal: AbortSignal): Promise<void> {
  let backoff = BACKOFF_START_MS;
  while (!signal.aborted) {
    const dir = deps.authDir();
    const creds = await loadCredentials<Creds>(dir).catch(() => null);
    if (!creds) {
      setStatus(ticId, { state: 'relink', lastError: 'No linked device is saved on this Mac. Link again to use Tic here.' });
      return;
    }
    let sock: WhatsAppSocket;
    try {
      sock = await deps.open({ creds, keys: keyStore(dir) });
    } catch {
      if (signal.aborted) return;
      setStatus(ticId, { state: 'offline', lastError: 'WhatsApp could not be reached. Tic will keep trying.' });
      await deps.sleep(backoff, signal);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
      continue;
    }
    const opened = deps.now();
    const closed = await connectionOnce(ticId, sock, creds, dir, deps, signal);
    dropLink(ticId, sock);
    if (signal.aborted) return;
    if (closed.code === LOGGED_OUT || closed.code === CONNECTION_REPLACED) {
      // Stopped, with no retry: the person links again from settings.
      setStatus(ticId, closed.code === LOGGED_OUT ? { state: 'relink', lastError: RELINK } : { state: 'relink', lastError: REPLACED });
      return;
    }
    if (closed.code === FORBIDDEN) {
      setStatus(ticId, { state: 'refused', lastError: REFUSED });
      return;
    }
    // WhatsApp asks for one restart right after a link: that reconnects at once, with the credentials it just saved.
    if (closed.code === RESTART_REQUIRED) continue;
    if (deps.now() - opened > STABLE_MS) backoff = BACKOFF_START_MS;
    setStatus(ticId, { state: 'offline', lastError: 'WhatsApp closed the connection. Tic is reconnecting.' });
    await deps.sleep(backoff, signal);
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
  }
}

/**
 * Starts the linked device for one Tic. Returns a stop function. One loop per Tic: a second call returns the first one's stop.
 * With no saved device it says so and does nothing, so the person links again from settings.
 */
export function startWhatsApp(ticId: string, options: Partial<WhatsAppDeps> = {}): () => void {
  const existing = loops.get(ticId);
  if (existing) return existing.stop;
  const deps = withDeps(options);
  const controller = new AbortController();
  const stop = () => {
    controller.abort();
    loops.delete(ticId);
  };
  loops.set(ticId, { stop });
  void runLoop(ticId, deps, controller.signal).finally(() => {
    if (loops.get(ticId)?.stop === stop) loops.delete(ticId);
  });
  return stop;
}

/**
 * Links this Mac to the person's WhatsApp: forgets any earlier device, makes fresh credentials, and starts the connection that
 * shows the QR code. The settings page asks for one confirmation before this is called.
 */
export async function linkWhatsApp(ticId: string, options: Partial<WhatsAppDeps> = {}): Promise<WhatsAppStatus> {
  const deps = withDeps(options);
  await unlinkQuietly(ticId, deps);
  const dir = deps.authDir();
  await saveCredentials(dir, await deps.freshCredentials());
  await writeJsonFile(linkedFile(ticId), { at: deps.now() });
  setStatus(ticId, { state: 'linking', qr: undefined, lastError: undefined });
  startWhatsApp(ticId, options);
  return whatsappStatus(ticId, options);
}

/** Logs the device out in WhatsApp (best effort), stops it, and deletes its credentials. */
async function unlinkQuietly(ticId: string, deps: WhatsAppDeps): Promise<void> {
  const link = links.get(ticId);
  if (link) await link.sock.logout().catch(() => undefined);
  loops.get(ticId)?.stop();
  if (link) {
    try { link.sock.end(undefined); } catch { /* already closed */ }
  }
  links.delete(ticId);
  await wipeCredentials(deps.authDir());
}

/** Unlink: logs out, deletes the credentials, and switches WhatsApp off for this Tic. */
export async function unlinkWhatsApp(ticId: string, options: Partial<WhatsAppDeps> = {}): Promise<void> {
  const deps = withDeps(options);
  await unlinkQuietly(ticId, deps);
  await saveSettings(ticId, { whatsapp: { on: false } });
  await rm(sentFile(ticId), { force: true });
  await rm(seenFile(ticId), { force: true });
  await rm(linkedFile(ticId), { force: true });
  statusByTic.delete(ticId);
}

export async function whatsappStatus(ticId: string, options: Partial<WhatsAppDeps> = {}): Promise<WhatsAppStatus> {
  const deps = withDeps(options);
  const [creds, settings] = await Promise.all([loadCredentials<Creds>(deps.authDir()).catch(() => null), readSettings(ticId)]);
  const live = statusByTic.get(ticId);
  const state: WhatsAppState = live?.state ?? (creds ? 'stopped' : 'off');
  return {
    // A QR link saves the account and leaves `registered` false: the library only sets that flag for a number code.
    linked: Boolean(creds?.account || creds?.registered) && settings.whatsapp?.on === true,
    state,
    ...(live?.qr && state === 'linking' ? { qr: live.qr } : {}),
    ...(live?.lastError ? { lastError: live.lastError } : {}),
  };
}

/** Sends text to the owner's own chat. Returns false when the device is not connected or the send did not go. */
export async function sendWhatsAppToOwner(ticId: string, text: string, options: Partial<WhatsAppDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const link = links.get(ticId);
  if (!link || (await readSettings(ticId)).whatsapp?.on !== true) return false;
  return sendText(ticId, link, deps, text);
}

/** A checked file to the owner's WhatsApp chat: a picture as an image, anything else as a document. */
export async function sendFileToOwnerWhatsApp(ticId: string, file: { file: { name: string; path: string }; bytes: Buffer; mime: string }): Promise<boolean> {
  const link = links.get(ticId);
  const settings = await readSettings(ticId);
  if (!link || settings.whatsapp?.on !== true || !settings.whatsapp.jid) return false;
  const content: Obj = file.mime.startsWith('image/')
    ? { image: file.bytes, caption: file.file.name }
    : { document: file.bytes, mimetype: file.mime, fileName: file.file.name };
  try {
    const id = await sendToOwn(link, settings.whatsapp.jid, content, `tic-file-${Date.now().toString(36)}`);
    await recordSentPicture(ticId, { channel: 'whatsapp', chat: bare(settings.whatsapp.jid), messageId: id, path: file.file.path, name: file.file.name }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
