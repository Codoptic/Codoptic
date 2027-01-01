/**
 * Tic's Slack app: Socket Mode (outbound WebSocket, so no public address is needed), plain fetch for the Web API, and no library.
 * Two tokens live only in the macOS Keychain: the bot token (xoxb-) for the Web API and the app-level token (xapp-) that opens
 * the socket. Only the paired Slack user in the paired workspace is obeyed. Everyone else gets no answer and is counted.
 *
 * Where answers go: a direct message is answered in the direct message; a mention in a channel is answered in its thread. A
 * shared channel is read by others, so an answer that holds private data (mail, calendar, memory, files) is never posted
 * there. Tic posts a short note instead and sends the full answer, and any approval, to the direct message.
 */
import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { messagePieces, type MessagePiece } from '@/lib/outbound/diagramImage';
import { escapeSlack, slackBlocks, slackText, SLACK_PIECE_LIMIT, splitSlack } from '@/lib/outbound/slack';
import { ask, answer as answerApproval, channelMessage } from '../service';
import { closeOpen, openMessage, queuedOpenKey, takeCutOff, trackReply } from '../openMessages';
import { registerProgressPort } from '../jobProgress';
import { registerChannelSender } from '../channelReplies';
import { stopJob, takeJobNotices } from '../jobs';
import { forgetLearned, keepLearned } from '../learn';
import { readSettings, saveSettings } from '../settings';
import { readState, ticFolder } from '../store';
import type { Approval, Entry, LearnedFact } from '../types';
import { shared } from '../shared';
import { takeFiles, type SlackFile, type SlackMediaDeps } from './slackMedia';
import { pictureForReply, recordSentPicture, replyContext } from '../pictureReplies';
import { noteChannelState } from './outage';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const SLACK_BOT_ACCOUNT = 'tic-slack-bot-token';
export const SLACK_APP_ACCOUNT = 'tic-slack-app-token';
const API = 'https://slack.com/api';
const PAIRING_LASTS_MS = 60 * 60_000;
const PAIRING_TRIES = 5;
const BACKOFF_START_MS = 2_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** A gap this long between two of the connection's own checks means the Mac slept, so the socket is replaced. */
const SLEEP_GAP_MS = 2 * 60_000;
const CHECK_EVERY_MS = 30_000;
/** Messages already handled are remembered (on disk) so a redelivered event is never answered twice. */
const SEEN_KEEP = 300;
/** Slack asks for one message a second in a channel. */
const CHANNEL_GAP_MS = 1_100;
/** A call that fails for a slow-down, a server error or a dropped connection is tried this many times in all. */
const SEND_TRIES = 3;
/** The first wait before a retry, in ms, when Slack did not say how long to wait; it grows with each try. */
const SEND_WAIT_MS = 2_000;
const CUT_SHORT = 'Tic’s reply was cut short. Ask again for the rest.';
const NOT_SENT = 'Tic could not send its reply. Ask again in a moment.';
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,200}$/;
const APP_TOKEN = /^xapp-[A-Za-z0-9-]{10,200}$/;
// Alphabet without 0, O, 1, I so the code reads aloud clearly.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const WORKING = 'Working on it…';
const PRIVATE_NOTE = 'That answer holds your private data, so Tic has sent it in your direct message. Private answers stay out of shared channels.';
const NOTHING_HEARD = 'I can read text, photos, PDFs, text files and voice notes. Other kinds of message are not read yet.';
const AUTH_ERRORS = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'invalid_app_token', 'not_allowed_token_type']);

export type SlackState = 'off' | 'running' | 'bad_token' | 'offline' | 'stopped';

export interface SlackStatus {
  /** Tokens stored in the Keychain. Their values are never returned. */
  configured: { bot: boolean; app: boolean };
  /** A Slack user has been paired for this Tic. */
  paired: boolean;
  state: SlackState;
  pairing: { pending: boolean; expiresAt?: number; locked?: boolean };
  botName?: string;
  workspace?: string;
  /** Messages from anyone other than the paired user since this app started. They got no answer. */
  ignored: number;
  lastError?: string;
}

/** The socket as the channel uses it. Node's WebSocket fits; tests give a real local one. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void, options?: { once?: boolean }): void;
}

/** Everything the channel reaches out to. Tests replace these; production uses the real ones. */
export interface SlackDeps {
  fetch: typeof fetch;
  keychain: Pick<SecretKeychain, 'get' | 'set' | 'remove'>;
  ask: typeof ask;
  answer: typeof answerApproval;
  now: () => number;
  /** Waits for ms unless the signal aborts first. Resolves either way. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  socket: (url: string) => SocketLike;
  media?: Pick<SlackMediaDeps, 'describe' | 'transcribe'>;
  /** Cuts a message into words and diagram pictures. Left out in production, so the real drawing is used. */
  pieces?: (message: string) => Promise<MessagePiece[]>;
  /**
   * Checked right before each send of a queued answer, after any wait: false means Slack was switched off, re-paired or given
   * another token since the message arrived, so nothing more is posted. Left out for setup, pairing and learned-fact sends.
   */
  gate?: () => Promise<boolean>;
  /** Keep and Forget for learned facts. Left out in production, so learn.ts is used. */
  learned?: { keep: (ticId: string, factId: string) => Promise<void>; forget: (ticId: string, factId: string) => Promise<unknown> };
}

interface PairingFile {
  salt: string;
  hash: string;
  expiresAt: number;
  wrong: number;
  by?: Record<string, number>;
}

/** Events handled, and the one still open when Tic was stopped. A bare list is the older form, still read. */
interface SeenFile {
  keys: string[];
  open?: string;
}

interface SlackEvent {
  type: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  channel?: string;
  channel_type?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFile[];
  attachments?: unknown[];
}

interface EventsPayload { type?: string; team_id?: string; event_id?: string; event?: SlackEvent }

interface InteractivePayload {
  type?: string;
  team?: { id?: string };
  user?: { id?: string; team_id?: string };
  channel?: { id?: string };
  message?: { ts?: string; blocks?: Array<{ type: string; [key: string]: unknown }> };
  actions?: Array<{ action_id?: string; value?: string }>;
}

/** A Web API answer. `data` is the whole JSON body, read with the field helpers below rather than trusted by type. */
type ApiReply = { ok: true; data: ApiBody } | { ok: false; error: string; retryAfter?: number };
type ApiBody = Record<string, unknown>;

const asText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** A network failure. The message never includes a token. */
class NetworkError extends Error {}

const statusByTic = shared('slack.status', () => new Map<string, { state: SlackState; lastError?: string; botName?: string; workspace?: string; ignored: number }>());
const pollers = shared('slack.pollers', () => new Map<string, { stop: () => void }>());
const queues = shared('slack.queues', () => new Map<string, Promise<void>>());
const lastPost = shared('slack.lastPost', () => new Map<string, number>());
const answered = shared('slack.answered', () => new Set<string>());

const defaults = (): SlackDeps => ({
  fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  keychain: new SecretKeychain(),
  ask,
  answer: answerApproval,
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
  socket: (url) => new WebSocket(url) as unknown as SocketLike,
  learned: { keep: keepLearned, forget: forgetLearned },
});

const withDeps = (overrides: Partial<SlackDeps> = {}): SlackDeps => ({ ...defaults(), ...overrides });

/** One Web API call. The token travels only in the Authorization header. A 429 is reported with its Retry-After. */
async function callSlack(deps: SlackDeps, token: string, method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ApiReply> {
  let response: Response;
  try {
    response = await deps.fetch(`${API}/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new NetworkError('network');
  }
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    return { ok: false, error: 'ratelimited', retryAfter: Number.isFinite(seconds) && seconds > 0 ? seconds : 1 };
  }
  let json: ApiBody;
  try {
    json = await response.json();
  } catch {
    return { ok: false, error: `http_${response.status}` };
  }
  if (json.ok) return { ok: true, data: json };
  return { ok: false, error: typeof json.error === 'string' ? json.error : 'unknown_error' };
}

/** Slack errors that are the server's or the connection's fault, not the words': these are tried again. */
const TRANSIENT_ERRORS = new Set(['ratelimited', 'internal_error', 'fatal_error', 'request_timeout', 'service_unavailable', 'ratelimited_error']);
const isTransient = (reply: ApiReply): boolean => !reply.ok && (TRANSIENT_ERRORS.has(reply.error) || /^http_5\d\d$/.test(reply.error));

/**
 * Like callSlack, but a slow-down, a server error or a dropped connection is tried again: at most SEND_TRIES in all, each wait
 * at most 30 seconds, as Slack asks. A reply that is still refused comes back as it is, so the caller can say so.
 */
async function callWithRetry(deps: SlackDeps, token: string, method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ApiReply> {
  let reply: ApiReply | null = null;
  for (let attempt = 1; attempt <= SEND_TRIES; attempt++) {
    try {
      reply = await callSlack(deps, token, method, body, signal);
    } catch (error) {
      if (signal?.aborted || !(error instanceof NetworkError) || attempt === SEND_TRIES) throw error;
      reply = { ok: false, error: 'network' };
    }
    if (!isTransient(reply) || attempt === SEND_TRIES) return reply;
    const asked = reply.ok ? undefined : reply.retryAfter;
    await deps.sleep(asked ? Math.min(asked, 30) * 1000 : Math.min(SEND_WAIT_MS * attempt, 30_000), signal);
  }
  return reply!;
}

const pairingFile = (ticId: string) => path.join(ticFolder(ticId), 'slack-pairing.json');
const seenFile = (ticId: string) => path.join(ticFolder(ticId), 'slack-seen.json');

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

const hashCode = (code: string, salt: Buffer) => scrypt(code.toUpperCase(), salt, 32);

function newCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

const setStatus = (ticId: string, change: Partial<{ state: SlackState; lastError?: string; botName?: string; workspace?: string }>) => {
  const prev = statusByTic.get(ticId) ?? { state: 'off' as SlackState, ignored: 0 };
  statusByTic.set(ticId, { ...prev, ...change });
  void noteChannelState(ticId, 'slack', change.state, change.lastError);
};

/** Makes a new pairing code for this Tic, valid for an hour. It replaces any earlier code. */
export async function startSlackPairing(ticId: string, options: Partial<SlackDeps> = {}): Promise<{ code: string; expiresAt: number }> {
  const deps = withDeps(options);
  const code = newCode();
  const salt = randomBytes(16);
  const expiresAt = deps.now() + PAIRING_LASTS_MS;
  await writeJsonFile(pairingFile(ticId), { salt: salt.toString('hex'), hash: (await hashCode(code, salt)).toString('hex'), expiresAt, wrong: 0 } satisfies PairingFile);
  return { code, expiresAt };
}

/** The code as typed in a direct message: the eight letters alone, in any case. */
export function codeIn(text: string): string | null {
  const alone = text.trim().toUpperCase();
  return alone.length === CODE_LENGTH && [...alone].every((letter) => CODE_ALPHABET.includes(letter)) ? alone : null;
}

/** Checks a code sent in a direct message. Five wrong tries a person, fifty in all, then the pairing locks. */
async function checkPairing(ticId: string, typed: string, userId: string, deps: SlackDeps): Promise<'ok' | 'wrong' | 'expired' | 'locked' | 'none'> {
  const file = await readJsonFile<PairingFile>(pairingFile(ticId));
  if (!file) return 'none';
  const tried = file.by?.[userId] ?? 0;
  if (tried >= PAIRING_TRIES || file.wrong >= PAIRING_TRIES * 10) return 'locked';
  if (file.expiresAt <= deps.now()) return 'expired';
  const salt = Buffer.from(file.salt, 'hex');
  const expected = Buffer.from(file.hash, 'hex');
  const given = await hashCode(typed.trim(), salt);
  if (given.length === expected.length && timingSafeEqual(given, expected)) {
    await rm(pairingFile(ticId), { force: true });
    return 'ok';
  }
  file.wrong += 1;
  file.by = { ...file.by, [userId]: tried + 1 };
  await writeJsonFile(pairingFile(ticId), file);
  return tried + 1 >= PAIRING_TRIES ? 'locked' : 'wrong';
}

/** Checks both tokens with Slack and returns the bot's name. Throws in plain words when one is refused. */
async function checkTokens(deps: SlackDeps, bot: string, app: string): Promise<{ botName?: string; workspace?: string; botUserId?: string }> {
  const me = await callSlack(deps, bot, 'auth.test').catch(() => { throw new Error('Slack could not be reached. Try again.'); });
  if (!me.ok) throw new Error(AUTH_ERRORS.has(me.error) ? 'Slack did not accept the bot token (xoxb-).' : 'Slack refused the bot token.');
  const socket = await callSlack(deps, app, 'apps.connections.open').catch(() => { throw new Error('Slack could not be reached. Try again.'); });
  if (!socket.ok) throw new Error(AUTH_ERRORS.has(socket.error) ? 'Slack did not accept the app-level token (xapp-). It needs the connections:write scope.' : 'Slack refused the app-level token.');
  return { botName: asText(me.data.user), workspace: asText(me.data.team), botUserId: asText(me.data.user_id) };
}

/** Stores both tokens in the Keychain after Slack confirms them. The values are never returned. */
export async function saveSlackTokens(tokens: { bot: string; app: string }, options: Partial<SlackDeps> = {}): Promise<{ botName?: string; workspace?: string }> {
  const deps = withDeps(options);
  const bot = tokens.bot.trim();
  const app = tokens.app.trim();
  if (!BOT_TOKEN.test(bot)) throw new Error('The bot token starts with xoxb-. Copy it from OAuth & Permissions.');
  if (!APP_TOKEN.test(app)) throw new Error('The app-level token starts with xapp-. Copy it from Basic Information.');
  const checked = await checkTokens(deps, bot, app);
  await deps.keychain.set(SLACK_BOT_ACCOUNT, bot);
  await deps.keychain.set(SLACK_APP_ACCOUNT, app);
  return { botName: checked.botName, workspace: checked.workspace };
}

/** Checks the stored tokens again. Used by the Test button. */
export async function testSlack(ticId: string, options: Partial<SlackDeps> = {}): Promise<{ botName?: string; workspace?: string }> {
  const deps = withDeps(options);
  const [bot, app] = await Promise.all([deps.keychain.get(SLACK_BOT_ACCOUNT), deps.keychain.get(SLACK_APP_ACCOUNT)]);
  if (!bot || !app) throw new Error('Paste both Slack tokens first.');
  const checked = await checkTokens(deps, bot, app);
  if (checked.botUserId) {
    const current = await readSettings(ticId);
    await saveSettings(ticId, { slack: { on: current.slack?.on ?? false, ...current.slack, botUserId: checked.botUserId } });
  }
  setStatus(ticId, { botName: checked.botName, workspace: checked.workspace });
  return { botName: checked.botName, workspace: checked.workspace };
}

/**
 * A pair of tokens written in the environment file (TIC_SLACK_BOT_TOKEN and TIC_SLACK_APP_TOKEN) is taken into the Keychain once,
 * for a Tic whose Slack was never set up. Removing Slack in the app records that it is off, so it is not brought back.
 */
export async function adoptEnvSlack(ticId: string, options: Partial<SlackDeps> = {}): Promise<boolean> {
  const bot = process.env.TIC_SLACK_BOT_TOKEN?.trim();
  const app = process.env.TIC_SLACK_APP_TOKEN?.trim();
  if (!bot || !app) return false;
  const deps = withDeps(options);
  if ((await readSettings(ticId)).slack !== undefined || (await deps.keychain.get(SLACK_BOT_ACCOUNT))) return false;
  await saveSlackTokens({ bot, app }, options);
  await saveSettings(ticId, { slack: { on: true } });
  return true;
}

/** Forgets both tokens, the paired user and any pairing code. Stops the socket for this Tic. */
export async function removeSlack(ticId: string, options: Partial<SlackDeps> = {}): Promise<void> {
  const deps = withDeps(options);
  pollers.get(ticId)?.stop();
  await deps.keychain.remove(SLACK_BOT_ACCOUNT);
  await deps.keychain.remove(SLACK_APP_ACCOUNT);
  await saveSettings(ticId, { slack: { on: false } });
  await rm(pairingFile(ticId), { force: true });
  await rm(seenFile(ticId), { force: true });
  statusByTic.delete(ticId);
}

export async function slackStatus(ticId: string, options: Partial<SlackDeps> = {}): Promise<SlackStatus> {
  const deps = withDeps(options);
  const [bot, app, settings, pairing] = await Promise.all([
    deps.keychain.get(SLACK_BOT_ACCOUNT),
    deps.keychain.get(SLACK_APP_ACCOUNT),
    readSettings(ticId),
    readJsonFile<PairingFile>(pairingFile(ticId)),
  ]);
  const live = statusByTic.get(ticId);
  const state: SlackState = live?.state ?? (pollers.has(ticId) ? 'running' : bot && app ? 'stopped' : 'off');
  const pending = !!pairing && pairing.expiresAt > deps.now() && pairing.wrong < PAIRING_TRIES;
  return {
    configured: { bot: !!bot, app: !!app },
    paired: settings.slack?.userId !== undefined,
    state,
    pairing: { pending, ...(pairing ? { expiresAt: pairing.expiresAt } : {}), ...(pairing && pairing.wrong >= PAIRING_TRIES * 10 ? { locked: true } : {}) },
    ignored: live?.ignored ?? 0,
    ...(live?.botName ? { botName: live.botName } : {}),
    ...(live?.workspace ? { workspace: live.workspace } : {}),
    ...(live?.lastError ? { lastError: live.lastError } : {}),
  };
}

/** Keeps the message order for one Tic: events are handled one after another, never two at once. */
function enqueue(ticId: string, work: () => Promise<void>): void {
  const previous = queues.get(ticId) ?? Promise.resolve();
  const next = previous.then(work).catch((error: unknown) => {
    setStatus(ticId, { lastError: `A message could not be handled: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 120)}` });
  });
  queues.set(ticId, next);
}

/** Posts a message, spaced so one channel gets no more than a message a second. Returns the new message's timestamp. */
/** Waits until this channel may take another write, so posts and edits stay inside Slack's one-a-second pace. */
async function pace(deps: SlackDeps, ticId: string, channel: string): Promise<boolean> {
  const last = lastPost.get(`${ticId}:${channel}`) ?? 0;
  const wait = last + CHANNEL_GAP_MS - deps.now();
  if (wait > 0) await deps.sleep(wait);
  // Checked after the wait, so the state is the one at the moment of the send.
  if (deps.gate && !(await deps.gate())) return false;
  lastPost.set(`${ticId}:${channel}`, deps.now());
  return true;
}

/** What became of one post: its timestamp, refused by Slack, or not sent at all because Slack was switched off in the meantime. */
type Posted = { kind: 'sent'; ts?: string } | { kind: 'failed' } | { kind: 'gated' };

/** Errors that a plain resend would not fix: a slow-down (paced, not retried here) and a token that is missing or refused. */
const NO_PLAIN_RESEND = new Set(['ratelimited', 'not_authed', 'invalid_auth', 'token_revoked', 'token_expired', 'account_inactive', 'missing_token']);

/**
 * A message with blocks that Slack does not take (for any reason but a slow-down or a missing token) is sent once more with the
 * same text and no blocks, so its words still arrive. The text is the plain form, so nothing is lost.
 */
async function withPlainFallback(attempt: (withBlocks: boolean) => Promise<ApiReply | null>, hasBlocks: boolean): Promise<ApiReply | null> {
  const first = await attempt(hasBlocks);
  if (!hasBlocks || first?.ok || (first && NO_PLAIN_RESEND.has(first.error))) return first;
  return attempt(false);
}

async function postOutcome(deps: SlackDeps, token: string, ticId: string, channel: string, text: string, extra: { thread_ts?: string; blocks?: unknown[] } = {}): Promise<Posted> {
  if (!(await pace(deps, ticId, channel))) return { kind: 'gated' };
  const reply = await withPlainFallback((withBlocks) => callWithRetry(deps, token, 'chat.postMessage', { channel, text, ...(extra.thread_ts ? { thread_ts: extra.thread_ts } : {}), ...(withBlocks && extra.blocks ? { blocks: extra.blocks } : {}), unfurl_links: false, unfurl_media: false }).catch(() => null), !!extra.blocks);
  return reply?.ok ? { kind: 'sent', ts: asText(reply.data.ts) } : { kind: 'failed' };
}

async function post(deps: SlackDeps, token: string, ticId: string, channel: string, text: string, extra: { thread_ts?: string; blocks?: unknown[] } = {}): Promise<string | undefined> {
  const posted = await postOutcome(deps, token, ticId, channel, text, extra);
  return posted.kind === 'sent' ? posted.ts : undefined;
}

async function update(deps: SlackDeps, token: string, ticId: string, channel: string, ts: string, text: string, blocks?: unknown[]): Promise<boolean> {
  if (!(await pace(deps, ticId, channel))) return false;
  const reply = await withPlainFallback((withBlocks) => callWithRetry(deps, token, 'chat.update', { channel, ts, text, ...(withBlocks && blocks ? { blocks } : {}) }).catch(() => null), !!blocks);
  return !!reply?.ok;
}

async function remove(deps: SlackDeps, token: string, ticId: string, channel: string, ts: string): Promise<void> {
  if (!(await pace(deps, ticId, channel))) return;
  await callWithRetry(deps, token, 'chat.delete', { channel, ts }).catch(() => null);
}

/**
 * Sends a Markdown reply in order. Words go as text; a Mermaid diagram goes as a picture in its place, and as its source when
 * the picture cannot be uploaded, so nothing is lost or reordered. The working note is replaced by the first words, or removed
 * when the reply opens with a picture.
 */
async function sendReply(deps: SlackDeps, token: string, ticId: string, channel: string, threadTs: string | undefined, markdown: string, placeholder?: string): Promise<void> {
  const pieces = await (deps.pieces ?? messagePieces)(markdown || ' ');
  let first = placeholder;
  const threadExtra = threadTs ? { thread_ts: threadTs } : {};
  if (first && pieces[0]?.kind === 'diagram') {
    await remove(deps, token, ticId, channel, first);
    first = undefined;
  }
  // Once a piece is refused for good, the rest is not posted, and the person is told the reply stopped part way. A working note
  // that has not been replaced yet is turned into that words, so it does not stay up for ever.
  let sentAny = false;
  const stopped = async (): Promise<void> => {
    const words = sentAny ? CUT_SHORT : NOT_SENT;
    if (first && (await update(deps, token, ticId, channel, first, words))) return;
    await postOutcome(deps, token, ticId, channel, words, threadExtra);
  };
  for (const piece of pieces) {
    if (piece.kind === 'diagram') {
      if (await sharePicture(deps, token, channel, threadTs, piece.png)) { sentAny = true; continue; }
      // The picture did not go: its source goes in the same place, with the words around it unchanged.
      for (const chunk of splitSlack(slackText(`\`\`\`mermaid\n${piece.source}\n\`\`\``))) {
        const posted = await postOutcome(deps, token, ticId, channel, chunk, threadExtra);
        if (posted.kind === 'gated') return;
        if (posted.kind === 'failed') return stopped();
        sentAny = true;
      }
      continue;
    }
    // A piece with a table goes as Slack's table block when it fits; its plain text is still sent with it as the fallback.
    const whole = slackText(piece.source);
    const native = whole.length <= SLACK_PIECE_LIMIT ? slackBlocks(piece.source) : null;
    for (const chunk of native ? [whole] : splitSlack(whole)) {
      if (first && (await update(deps, token, ticId, channel, first, chunk, native ?? undefined))) { first = undefined; sentAny = true; continue; }
      first = undefined;
      const posted = await postOutcome(deps, token, ticId, channel, chunk, native ? { ...threadExtra, blocks: native } : threadExtra);
      if (posted.kind === 'gated') return;
      if (posted.kind === 'failed') return stopped();
      sentAny = true;
    }
  }
  if (first) await remove(deps, token, ticId, channel, first);
}

/** A picture by Slack's current upload flow: an address for the bytes, the bytes, then the file shared to the channel. */
async function sharePicture(deps: SlackDeps, token: string, channel: string, threadTs: string | undefined, png: Buffer): Promise<boolean> {
  return shareFile(deps, token, channel, threadTs, png, 'diagram.png', 'Diagram', 'image/png');
}

/** A file by Slack's current upload flow: an address for the bytes, the bytes, then the file shared to the channel. */
async function shareFile(deps: SlackDeps, token: string, channel: string, threadTs: string | undefined, bytes: Buffer, filename: string, title: string, mime: string, onShared?: (ts: string) => Promise<void>): Promise<boolean> {
  if (deps.gate && !(await deps.gate())) return false;
  const started = await callWithRetry(deps, token, 'files.getUploadURLExternal', { filename, length: bytes.length }).catch(() => null);
  const uploadUrl = started?.ok ? asText(started.data.upload_url) : undefined;
  const fileId = started?.ok ? asText(started.data.file_id) : undefined;
  if (!uploadUrl || !fileId) return false;
  if (deps.gate && !(await deps.gate())) return false;
  const sent = await deps.fetch(uploadUrl, { method: 'POST', headers: { 'content-type': mime }, body: new Uint8Array(bytes) })
    .then((response) => response.ok)
    .catch(() => false);
  if (!sent) return false;
  if (deps.gate && !(await deps.gate())) return false;
  const shared = await callWithRetry(deps, token, 'files.completeUploadExternal', {
    files: [{ id: fileId, title }],
    channel_id: channel,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  }).catch(() => null);
  if (shared?.ok && onShared) {
    // Slack says which message the file was posted in on the file's shares (files.info).
    const info = await callWithRetry(deps, token, 'files.info', { file: fileId }).catch(() => null);
    const ts = info?.ok ? postedTs(info.data, channel) : undefined;
    if (ts) await onShared(ts);
  }
  return !!shared?.ok;
}

/** The message ts a shared file was posted as in a channel, from a files.info reply. */
function postedTs(data: unknown, channel: string): string | undefined {
  const shares = (data as { file?: { shares?: { public?: Record<string, Array<{ ts?: unknown }>>; private?: Record<string, Array<{ ts?: unknown }>> } } }).file?.shares;
  return asText(shares?.public?.[channel]?.[0]?.ts) ?? asText(shares?.private?.[channel]?.[0]?.ts);
}

const approvalBlocks = (approvalId: string, preview: string): unknown[] => {
  // The preview is shown exactly as written, in pieces that fit Slack's section limit. Nothing is cut short.
  const chunks = Array.from({ length: Math.max(1, Math.ceil(preview.length / 2800)) }, (_, i) => preview.slice(i * 2800, (i + 1) * 2800));
  return [
    { type: 'section', text: { type: 'mrkdwn', text: '*Waiting for your yes*' } },
    ...chunks.map((chunk) => ({ type: 'section', text: { type: 'mrkdwn', text: `\`\`\`\n${escapeSlack(chunk)}\n\`\`\`` } })),
    {
      type: 'actions',
      block_id: `ap_${approvalId}`,
      elements: [
        { type: 'button', action_id: `ap:${approvalId}:y`, text: { type: 'plain_text', text: 'Approve' }, style: 'primary', value: `${approvalId}:y` },
        { type: 'button', action_id: `ap:${approvalId}:n`, text: { type: 'plain_text', text: 'Decline' }, style: 'danger', value: `${approvalId}:n` },
      ],
    },
  ];
};

/**
 * A learned fact, sent to the paired person's direct message with Keep and Forget. A private fact never leaves the Mac.
 * The card is the fact as written, and the buttons are the only way to answer it.
 */
export async function sendLearnedToOwner(ticId: string, facts: LearnedFact[], options: Partial<SlackDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings, state] = await Promise.all([deps.keychain.get(SLACK_BOT_ACCOUNT), readSettings(ticId), readState(ticId)]);
  if (!token || !settings.slack?.userId) return false;
  const channel = await directChannel(deps, token, ticId);
  if (!channel) return false;
  let sent = true;
  for (const fact of facts) {
    if (state.memory.find((item) => item.id === fact.id)?.private) continue;
    const ts = await post(deps, token, ticId, channel, `Learned: ${fact.text}`, { blocks: learnedBlocks(fact.id, fact.text) });
    sent = sent && ts !== undefined;
  }
  return sent;
}

const learnedBlocks = (factId: string, text: string): unknown[] => [
  { type: 'section', text: { type: 'mrkdwn', text: `*Learned*\n\`\`\`\n${escapeSlack(text)}\n\`\`\`` } },
  {
    type: 'actions',
    block_id: `lk_${factId}`,
    elements: [
      { type: 'button', action_id: `lk:${factId}:k`, text: { type: 'plain_text', text: 'Keep' }, value: `${factId}:k` },
      { type: 'button', action_id: `lk:${factId}:f`, text: { type: 'plain_text', text: 'Forget' }, value: `${factId}:f` },
    ],
  },
];

/** Opens (or reuses) the direct message with the paired user. */
async function directChannel(deps: SlackDeps, token: string, ticId: string): Promise<string | null> {
  const settings = await readSettings(ticId);
  if (settings.slack?.dmChannel) return settings.slack.dmChannel;
  if (!settings.slack?.userId) return null;
  const opened = await callWithRetry(deps, token, 'conversations.open', { users: settings.slack.userId }).catch(() => null);
  const channelInfo = opened?.ok ? opened.data.channel : undefined;
  const id = typeof channelInfo === 'object' && channelInfo !== null ? asText((channelInfo as { id?: unknown }).id) : undefined;
  if (!id) return null;
  await saveSettings(ticId, { slack: { ...settings.slack, on: settings.slack.on, dmChannel: id } });
  return id;
}

/** Sends text to the paired person's direct message. Returns false when Slack is not paired or refuses. */
export async function sendSlackToOwner(ticId: string, text: string, options: Partial<SlackDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings] = await Promise.all([deps.keychain.get(SLACK_BOT_ACCOUNT), readSettings(ticId)]);
  if (!token || !settings.slack?.userId) return false;
  const channel = await directChannel(deps, token, ticId);
  if (!channel) return false;
  await sendReply(deps, token, ticId, channel, undefined, text);
  return true;
}

/** A job's message: its line, and a Stop button while the job is still going. */
function progressBlocks(text: string, jobId: string, live: boolean): unknown[] {
  return [
    { type: 'section', text: { type: 'plain_text', text: text.slice(0, 2_900) } },
    ...(live ? [{ type: 'actions', elements: [{ type: 'button', action_id: `js:${jobId}`, text: { type: 'plain_text', text: 'Stop' }, value: jobId }] }] : []),
  ];
}

/** Checks the event's source against the pairing before the words are used. */
function isOwner(slack: NonNullable<Awaited<ReturnType<typeof readSettings>>['slack']>, userId: string | undefined, teamId: string | undefined): boolean {
  return slack.userId !== undefined && userId === slack.userId && (slack.teamId === undefined || teamId === slack.teamId);
}

async function tryPairing(ticId: string, token: string, event: SlackEvent, teamId: string | undefined, deps: SlackDeps, quiet: boolean): Promise<void> {
  const userId = event.user!;
  const channel = event.channel!;
  const code = codeIn(event.text ?? '');
  // Words that are not a code get no answer: the pairing is shown in the app on the Mac.
  if (code === null) return;
  const verdict = await checkPairing(ticId, code, userId, deps);
  if (verdict === 'ok') {
    const previous = (await readSettings(ticId)).slack;
    await saveSettings(ticId, { slack: { ...previous, on: true, userId, ...(teamId ? { teamId } : {}), dmChannel: channel } });
    await post(deps, token, ticId, channel, 'Paired. Tic will answer here, and in a channel when you mention me.');
    return;
  }
  if (quiet) return;
  if (verdict === 'wrong') await post(deps, token, ticId, channel, 'That code is not right. Check the app and try again.');
  else if (verdict === 'locked') await post(deps, token, ticId, channel, 'Too many wrong tries. Start pairing again in the app.');
  else if (verdict === 'expired') await post(deps, token, ticId, channel, 'That code has run out. Start pairing again in the app.');
}

/** Seconds before the working note first says it is still going, then how often it is updated after that. */
const PROGRESS_FIRST_MS = 20_000;
const PROGRESS_EVERY_MS = 30_000;

/**
 * Keeps the one working note saying it is still going, for an answer that takes a while. It edits that note only, never posts a
 * new message, and is slow enough to stay inside Slack's limits. Returns a stop that waits for any edit in flight, so no late
 * edit can land on top of the answer.
 */
function startProgress(deps: SlackDeps, token: string, ticId: string, channel: string, ts: string): () => Promise<void> {
  const controller = new AbortController();
  const started = deps.now();
  let inFlight: Promise<unknown> = Promise.resolve();
  const loop = (async () => {
    let wait = PROGRESS_FIRST_MS;
    for (;;) {
      await deps.sleep(wait, controller.signal);
      if (controller.signal.aborted) return;
      const minutes = Math.floor((deps.now() - started) / 60_000);
      const note = minutes ? `Still working on it… ${minutes} min` : 'Still working on it…';
      inFlight = update(deps, token, ticId, channel, ts, note);
      await inFlight;
      wait = PROGRESS_EVERY_MS;
    }
  })();
  void loop;
  return async () => {
    controller.abort();
    await inFlight;
  };
}

/** A message from the paired person, in a direct message or a channel mention. The reply goes where the words came from. */
/** Set when a reply is still being made after the event was dispatched: the event is closed once it is sent. */
interface Hold { delivery?: Promise<void> }

async function answerOwner(ticId: string, token: string, sourceDeps: SlackDeps, armed: Armed, job: { channel: string; threadTs?: string; shared: boolean; text: string; files: SlackFile[]; untrusted: boolean; openKey?: string; about?: string }): Promise<Hold | undefined> {
  // Every send in this answer goes through the gate, so a switched-off or re-paired Slack posts nothing more.
  const deps: SlackDeps = { ...sourceDeps, gate: () => stillArmed(sourceDeps, ticId, armed) };
  const placeholder = await post(deps, token, ticId, job.channel, WORKING, job.threadTs ? { thread_ts: job.threadTs } : {});
  const started = deps.now();

  let body = job.text;
  let facts: { private?: boolean; untrusted?: boolean } = job.untrusted ? { untrusted: true } : {};
  if (job.files.length) {
    const taken = await takeFiles(token, job.files, job.text, { ticId, untrusted: job.untrusted, fetch: deps.fetch, ...deps.media });
    if (taken.kind === 'reply') {
      if (placeholder) await update(deps, token, ticId, job.channel, placeholder, taken.text);
      else await post(deps, token, ticId, job.channel, taken.text, job.threadTs ? { thread_ts: job.threadTs } : {});
      return;
    }
    if (taken.kind === 'message') { body = taken.text; facts = { ...facts, ...taken.facts }; }
  }
  if (!body.trim()) {
    if (placeholder) await update(deps, token, ticId, job.channel, placeholder, NOTHING_HEARD);
    return;
  }

  // The model is not called at all once Slack has been switched off: no answer is written that cannot be sent.
  if (!(await deps.gate!())) return;
  // A stop or a change of direction is read now. The reply is sent when it is ready, so the next event is not held up.
  const handled = await channelMessage(ticId, body.slice(0, 20_000), 'slack', facts, { openKey: job.openKey, ...(job.about ? { about: job.about } : {}) }, deps.ask);
  let waitingNote = placeholder;
  if (handled.text) {
    if (placeholder) await update(deps, token, ticId, job.channel, placeholder, handled.text);
    else await post(deps, token, ticId, job.channel, handled.text, job.threadTs ? { thread_ts: job.threadTs } : {});
    waitingNote = undefined;
  }
  if (!handled.reply) return undefined;
  const delivery = deliverOwnerReply(ticId, token, deps, job, waitingNote, started, handled.reply);
  return { delivery };
}

/** Sends the answer to a message once it is ready: the working note is replaced in place, then approvals are posted. */
async function deliverOwnerReply(ticId: string, token: string, deps: SlackDeps, job: { channel: string; threadTs?: string; shared: boolean; text: string; files: SlackFile[]; untrusted: boolean }, placeholder: string | undefined, started: number, replied: Promise<Entry | null>): Promise<void> {
  const stopProgress = placeholder ? startProgress(deps, token, ticId, job.channel, placeholder) : async () => undefined;
  let reply: Entry | null;
  try {
    reply = await replied;
  } finally {
    await stopProgress();
  }
  if (!reply) {
    const words = 'Tic could not answer just now. Try again in a moment.';
    if (placeholder) await update(deps, token, ticId, job.channel, placeholder, words);
    else await post(deps, token, ticId, job.channel, words, job.threadTs ? { thread_ts: job.threadTs } : {});
    return;
  }
  // The answer is private: a shared channel gets only the note, and the answer, pictures included, goes to the direct message.
  const direct = job.shared ? await directChannel(deps, token, ticId) : job.channel;
  if (job.shared && reply.private === true) {
    if (placeholder) await update(deps, token, ticId, job.channel, placeholder, PRIVATE_NOTE);
    else await post(deps, token, ticId, job.channel, PRIVATE_NOTE, job.threadTs ? { thread_ts: job.threadTs } : {});
    if (direct) await sendReply(deps, token, ticId, direct, undefined, reply.text);
  } else {
    await sendReply(deps, token, ticId, job.channel, job.threadTs, reply.text, placeholder);
  }

  // Approvals asked for by this reply. A shared channel never shows their words, so they go to the direct message.
  const state = await readState(ticId);
  const waiting = state.approvals.filter((item: Approval) => item.status === 'waiting' && item.createdAt >= started);
  const approvalChannel = job.shared ? direct : job.channel;
  if (approvalChannel) {
    for (const item of waiting) {
      await post(deps, token, ticId, approvalChannel, `Waiting for your yes: ${item.preview.slice(0, 200)}`, { blocks: approvalBlocks(item.id, item.preview) });
    }
  }
}


/** The bot token and the paired person when a message arrived. */
interface Armed { token: string; userId?: string }

async function armedAt(ticId: string, token: string): Promise<Armed> {
  return { token, userId: (await readSettings(ticId)).slack?.userId };
}

/** True only while Slack is still on, with the same bot token and the same paired person as when the message arrived. */
async function stillArmed(deps: SlackDeps, ticId: string, armed: Armed): Promise<boolean> {
  const [settings, token] = await Promise.all([readSettings(ticId), deps.keychain.get(SLACK_BOT_ACCOUNT)]);
  return settings.slack?.on === true && armed.userId !== undefined && settings.slack.userId === armed.userId && token === armed.token;
}

/**
 * One event, claimed before it is answered and closed once it is handled, as Telegram does with its updates. A restart in the
 * middle of an answer does not answer it twice, and the person is told it was interrupted rather than left in silence.
 */
async function processEvent(ticId: string, token: string, payload: EventsPayload, deps: SlackDeps, armed: Armed): Promise<void> {
  const event = payload.event;
  if (!event || (event.type !== 'message' && event.type !== 'app_mention')) return;
  const key = payload.event_id ?? `${event.channel}:${event.ts}`;
  const claim = await claimEvent(ticId, key, event);
  if (claim === 'done') return;
  try {
    const hold: Hold = {};
    await handleEvent(ticId, token, payload, deps, armed, hold);
    // A reply still being made closes the event when it is sent; a restart in the meantime says so once.
    if (hold.delivery) {
      trackReply(ticId, hold.delivery
        .catch(() => notifyInterrupted(ticId, token, event, deps, 'That message could not be handled. Send it again in a moment.').catch(() => undefined))
        .then(() => closeEvent(ticId, key).catch(() => undefined)));
      return;
    }
  } catch (error) {
    // One bad event must not stop the others; the error text is kept short and never shows a token.
    setStatus(ticId, { lastError: `A message could not be handled: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 120)}` });
    await notifyInterrupted(ticId, token, event, deps, 'That message could not be handled. Send it again in a moment.').catch(() => undefined);
  }
  await closeEvent(ticId, key).catch(() => undefined);
}

/** Tells the paired person, where their message was, that Tic stopped on it. Other people's messages get no reply. */
async function notifyInterrupted(ticId: string, token: string, event: SlackEvent, deps: SlackDeps, words = 'Tic restarted while working on your last message. Send it again if you still need it.'): Promise<void> {
  if (!event.channel || !event.user || (await readSettings(ticId)).slack?.userId !== event.user) return;
  await post(deps, token, ticId, event.channel, words, event.channel_type !== 'im' ? { thread_ts: event.thread_ts ?? event.ts } : {});
}

async function handleEvent(ticId: string, token: string, payload: EventsPayload, deps: SlackDeps, armed: Armed, hold: Hold): Promise<void> {
  const event = payload.event;
  if (!event || (event.type !== 'message' && event.type !== 'app_mention')) return;
  // Bots, edits and deletions are not messages from the person.
  if (event.bot_id || (event.subtype && event.subtype !== 'file_share' && event.subtype !== 'thread_broadcast')) return;
  if (!event.user || !event.channel) return;
  const settings = await readSettings(ticId);
  const slack = settings.slack ?? { on: false };
  const shared = event.channel_type !== 'im';
  // A message in a channel that is not a mention is not Tic's to read; the app is only sent mentions.
  if (event.type === 'message' && shared) return;
  if (event.user === slack.botUserId) return;

  if (slack.userId === undefined) {
    if (!shared) return tryPairing(ticId, token, event, payload.team_id, deps, false);
    await post(deps, token, ticId, event.channel, 'Pair me first: open Tic’s settings on your Mac, then send me the code in a direct message.', { thread_ts: event.thread_ts ?? event.ts });
    return;
  }
  if (!isOwner(slack, event.user, payload.team_id)) {
    // Someone else's message: no answer, counted. A valid code from them can still take over the pairing.
    const live = statusByTic.get(ticId);
    if (live) statusByTic.set(ticId, { ...live, ignored: live.ignored + 1 });
    if (!shared) await tryPairing(ticId, token, event, payload.team_id, deps, true);
    return;
  }

  const text = (event.text ?? '').replace(/^\s*<@[A-Z0-9]+>\s*/, '').trim();
  // A reply in the thread of a picture Tic sent is about that picture: Tic is told which one, beside the person's words.
  const about = await pictureForReply(ticId, 'slack', event.channel, event.thread_ts);
  hold.delivery = (await answerOwner(ticId, token, deps, armed, {
    openKey: `sl:${payload.event_id ?? `${event.channel}:${event.ts}`}`,
    channel: event.channel,
    threadTs: shared ? event.thread_ts ?? event.ts : undefined,
    shared,
    text,
    ...(about ? { about: replyContext(about) } : {}),
    files: event.files ?? [],
    untrusted: !!event.attachments?.length,
  }))?.delivery;
}

/** Whether an approval is settled: answered, lapsed, or no longer there. One still waiting keeps its buttons. */
async function approvalSettled(ticId: string, approvalId: string, now: number): Promise<boolean> {
  const item = (await readState(ticId)).approvals.find((approval) => approval.id === approvalId);
  return !item || item.status !== 'waiting' || item.expiresAt <= now;
}

async function handleInteractive(ticId: string, token: string, payload: InteractivePayload, deps: SlackDeps): Promise<void> {
  const settings = await readSettings(ticId);
  const slack = settings.slack;
  // Only the paired person's own button presses count.
  if (!slack || !isOwner(slack, payload.user?.id, payload.user?.team_id ?? payload.team?.id)) return;
  const action = payload.actions?.[0];
  const channel = payload.channel?.id;
  const ts = payload.message?.ts;
  const learnedMatch = /^lk:([A-Za-z0-9_-]{1,80}):([kf])$/.exec(action?.action_id ?? '');
  if (learnedMatch && channel && ts) {
    // Keep and Forget are answered in the direct message only, where the card was sent.
    if (channel !== slack.dmChannel) return;
    const factId = learnedMatch[1]!;
    const keep = learnedMatch[2] === 'k';
    const learned = deps.learned ?? { keep: keepLearned, forget: forgetLearned };
    const outcome = await (keep ? learned.keep(ticId, factId) : learned.forget(ticId, factId)).then(
      () => (keep ? 'Kept.' : 'Forgotten.'),
      () => null,
    );
    // Only a fact that was really kept or forgotten loses its buttons; a failed try keeps them, so it can be pressed again.
    if (!outcome) return;
    // Updated in place: the buttons go, so the fact cannot be answered twice.
    const kept = (payload.message?.blocks ?? []).filter((block) => block.type !== 'actions');
    await update(deps, token, ticId, channel, ts, outcome, [...kept, { type: 'context', elements: [{ type: 'mrkdwn', text: outcome }] }]);
    return;
  }
  // A running job's Stop button: the job is stopped, and its message says so when it ends (jobProgress.ts).
  const stopMatch = /^js:(job_[A-Za-z0-9_-]{1,80})$/.exec(action?.action_id ?? '');
  if (stopMatch) {
    await stopJob(ticId, stopMatch[1]!);
    return;
  }
  const match = /^ap:([A-Za-z0-9_-]{1,80}):([yn])$/.exec(action?.action_id ?? '');
  if (!match || !channel || !ts) return;
  const approvalId = match[1]!;
  if (answered.has(approvalId)) return;
  answered.add(approvalId);
  const result = await deps.answer(ticId, approvalId, match[2] === 'y', false, 'slack');
  // The buttons go only when the approval is settled. A paused or failed answer leaves it waiting, so it may be pressed again.
  if (!result.ok && !(await approvalSettled(ticId, approvalId, deps.now()))) {
    answered.delete(approvalId);
    return;
  }
  const outcome = result.ok ? (match[2] === 'y' ? 'Approved.' : 'Declined.') : (result.why ?? 'That is no longer waiting.');
  // Updated in place: the buttons go, so the answer cannot be given twice.
  const kept = (payload.message?.blocks ?? []).filter((block) => block.type !== 'actions');
  await update(deps, token, ticId, channel, ts, outcome, [...kept, { type: 'context', elements: [{ type: 'mrkdwn', text: outcome }] }]);
}

/**
 * Takes an event once: seen before, it is skipped. The paired person's message is open until its answer is sent
 * (openMessages.ts). Other people's messages are never open, so a restart says nothing to them.
 */
async function claimEvent(ticId: string, key: string, event: SlackEvent): Promise<'new' | 'done'> {
  const saved = await readJsonFile<SeenFile | string[]>(seenFile(ticId));
  const seen = Array.isArray(saved) ? saved : saved?.keys ?? [];
  if (seen.includes(key)) return 'done';
  await writeJsonFile(seenFile(ticId), { keys: [...seen, key].slice(-SEEN_KEEP) } satisfies SeenFile);
  if (event.channel && event.user && (await readSettings(ticId)).slack?.userId === event.user) {
    const thread = event.channel_type !== 'im' ? event.thread_ts ?? event.ts : undefined;
    await openMessage(ticId, { key: `sl:${key}`, channel: 'slack', target: event.channel, ...(thread ? { thread } : {}), at: Date.now() });
  }
  return 'new';
}

async function closeEvent(ticId: string, key: string): Promise<void> {
  await closeOpen(ticId, `sl:${key}`);
}

/**
 * Messages open when the last process ended are said to be cut off, once: the open list drops them as they are reported.
 * Said as soon as Slack is connected, without waiting for the next message.
 */
async function reportCutOffOnce(ticId: string, token: string, deps: SlackDeps): Promise<void> {
  for (const cut of await takeCutOff(ticId, 'slack', (key) => queuedOpenKey(ticId, key)).catch(() => [])) {
    await post(deps, token, ticId, cut.target, 'Tic restarted while working on your last message. Send it again if you still need it.', cut.thread ? { thread_ts: cut.thread } : {}).catch(() => undefined);
  }
  // One notice per job cut off by a restart, in the chat the job came from (jobs.ts). Words only for now: no buttons here yet.
  for (const notice of await takeJobNotices(ticId, 'slack').catch(() => [])) {
    if (notice.job.channel) await post(deps, token, ticId, notice.job.channel.target, notice.text).catch(() => undefined);
  }
}

/**
 * Starts the Socket Mode connection for one Tic. Returns a stop function. One connection per Tic per process: a second call
 * returns the first one's stop. A refused token stops it; a dropped connection, or a Mac that slept, is opened again with backoff.
 */
export function startSlack(ticId: string, options: Partial<SlackDeps> = {}): () => void {
  const existing = pollers.get(ticId);
  if (existing) return existing.stop;
  const deps = withDeps(options);
  const controller = new AbortController();
  const stop = () => {
    controller.abort();
    pollers.delete(ticId);
    const live = statusByTic.get(ticId);
    if (live && live.state !== 'bad_token') statusByTic.set(ticId, { ...live, state: 'stopped' });
  };
  pollers.set(ticId, { stop });
  void socketLoop(ticId, deps, controller.signal);
  return stop;
}

async function socketLoop(ticId: string, deps: SlackDeps, signal: AbortSignal): Promise<void> {
  const [bot, app] = await Promise.all([deps.keychain.get(SLACK_BOT_ACCOUNT).catch(() => null), deps.keychain.get(SLACK_APP_ACCOUNT).catch(() => null)]);
  if (!bot || !app) {
    setStatus(ticId, { state: 'off', lastError: 'No Slack tokens are stored on this Mac.' });
    pollers.delete(ticId);
    return;
  }
    // A job's progress is one message in the chat, changed in place as it goes (jobProgress.ts). Slack keeps changes about three seconds apart.
    registerProgressPort('slack', ticId, {
      gapMs: 3_000,
      send: (target, text, options) => post(deps, bot, ticId, target, text, { ...(options.thread ? { thread_ts: options.thread } : {}), blocks: progressBlocks(text, options.jobId, options.live) }),
      edit: (target, ref, text, options) => update(deps, bot, ticId, target, ref, text, progressBlocks(text, options.jobId, options.live)),
    });
    // A finished job's result is a new message in the chat it came from, formatted as an answer is (sendReply).
    registerChannelSender('slack', ticId, (target, text) => sendReply(deps, bot, ticId, target, undefined, text));
  let backoff = BACKOFF_START_MS;
  const wait = async (ms: number) => { await deps.sleep(ms, signal); };
  while (!signal.aborted) {
    let socket: SocketLike;
    try {
      const open = await callSlack(deps, app, 'apps.connections.open', {}, signal);
      if (signal.aborted) return;
      if (!open.ok) {
        if (AUTH_ERRORS.has(open.error)) {
          setStatus(ticId, { state: 'bad_token', lastError: 'Slack did not accept the stored app-level token.' });
          pollers.delete(ticId);
          return;
        }
        throw new NetworkError(open.error);
      }
      socket = await connect(deps, asText(open.data.url) ?? '', signal);
    } catch (error) {
      if (signal.aborted) return;
      const network = error instanceof NetworkError;
      setStatus(ticId, { state: 'offline', lastError: network ? 'Slack could not be reached. Tic will keep trying.' : 'The connection to Slack failed. Tic will keep trying.' });
      await wait(backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
      continue;
    }
    const opened = deps.now();
    // Queued, not awaited: a message or a close that comes before the socket is listened to is lost, and nothing says so.
    enqueue(ticId, () => reportCutOffOnce(ticId, bot, deps));
    await runConnection(ticId, socket, bot, deps, signal);
    if (signal.aborted) return;
    if (deps.now() - opened > 60_000) backoff = BACKOFF_START_MS;
    setStatus(ticId, { state: 'offline', lastError: 'Slack closed the connection. Tic is reconnecting.' });
    await wait(backoff);
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
  }
}

function connect(deps: SlackDeps, url: string, signal: AbortSignal): Promise<SocketLike> {
  return new Promise((resolve, reject) => {
    const socket = deps.socket(url);
    const abort = () => { socket.close(); reject(new NetworkError('aborted')); };
    signal.addEventListener('abort', abort, { once: true });
    socket.addEventListener('open', () => { signal.removeEventListener('abort', abort); resolve(socket); }, { once: true });
    socket.addEventListener('error', () => { signal.removeEventListener('abort', abort); reject(new NetworkError('socket')); }, { once: true });
  });
}

/** Reads frames until the socket closes, is asked to refresh, or the Mac slept. Resolves once it is closed. */
function runConnection(ticId: string, socket: SocketLike, botToken: string, deps: SlackDeps, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let lastCheck = deps.now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(check);
      signal.removeEventListener('abort', finish);
      try { socket.close(); } catch { /* already closed */ }
      resolve();
    };
    // A check that comes late means the Mac slept: the socket may be dead, so it is replaced.
    const check = setInterval(() => {
      const now = deps.now();
      if (now - lastCheck > SLEEP_GAP_MS) finish();
      lastCheck = now;
    }, CHECK_EVERY_MS);
    signal.addEventListener('abort', finish, { once: true });
    socket.addEventListener('close', finish, { once: true });
    socket.addEventListener('error', finish, { once: true });
    socket.addEventListener('message', (event) => {
      let frame: { type?: string; envelope_id?: string; payload?: unknown; reason?: string };
      try {
        frame = JSON.parse(String(event.data ?? ''));
      } catch {
        return;
      }
      if (frame.type === 'hello') { setStatus(ticId, { state: 'running', lastError: undefined }); return; }
      if (frame.type === 'disconnect') { finish(); return; }
      // Acknowledged first, so Slack does not redeliver while the answer is being written.
      if (frame.envelope_id) {
        try { socket.send(JSON.stringify({ envelope_id: frame.envelope_id })); } catch { finish(); return; }
      }
      if (frame.type === 'events_api') {
        const payload = frame.payload as EventsPayload;
        // What Slack was paired and switched on with when the message arrived: the queued answer is sent only while it still holds.
        const arrival = armedAt(ticId, botToken);
        enqueue(ticId, async () => processEvent(ticId, botToken, payload, deps, await arrival));
      } else if (frame.type === 'interactive') {
        const payload = frame.payload as InteractivePayload;
        enqueue(ticId, () => handleInteractive(ticId, botToken, payload, deps));
      }
    });
  });
}

/** A checked file to the owner's direct message, by Slack's current upload flow. */
export async function sendFileToOwnerSlack(ticId: string, file: { file: { name: string; path: string }; bytes: Buffer; mime: string }, options: Partial<SlackDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings] = await Promise.all([deps.keychain.get(SLACK_BOT_ACCOUNT), readSettings(ticId)]);
  if (!token || !settings.slack?.userId) return false;
  const channel = await directChannel(deps, token, ticId);
  if (!channel) return false;
  // The message the picture was posted in is kept, so a reply in its thread is about this picture.
  const onShared = (ts: string) => recordSentPicture(ticId, { channel: 'slack', chat: channel, messageId: ts, path: file.file.path, name: file.file.name }).then(() => undefined);
  return shareFile(deps, token, channel, undefined, file.bytes, file.file.name, file.file.name, file.mime, onShared);
}
