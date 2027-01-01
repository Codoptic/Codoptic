/**
 * Tic's Telegram bot: long polling with plain fetch, no library. One owner chat per Tic. The bot token lives only in the
 * macOS Keychain and is never written to a file or a log. Pairing is a short code shown in the app, stored as a salted hash.
 */
import { limitMb, type CheckedFile } from '../files';
import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { SecretKeychain } from '@/lib/code-space/runtime/mcp/keychain';
import { literalBlock, splitFormatted, telegramMessage, withoutFormatting, type Formatted } from '@/lib/outbound/telegram';
import { messagePieces, type MessagePiece } from '@/lib/outbound/diagramImage';
import { ask, answer as answerApproval, channelMessage } from '../service';
import type { Entry } from '../types';
import { forgetLearned, keepLearned } from '../learn';
import { currentUndo, offerUndo, undoMemory } from '../memoryUndo';
import { readSettings, saveSettings } from '../settings';
import { readState, ticFolder } from '../store';
import type { Approval, LearnedFact } from '../types';
import { takeMedia, type FileRef, type MediaDeps, type PhotoSize } from './telegramMedia';
import { shared } from '../shared';
import { registerChannelSender } from '../channelReplies';
import { pictureForReply, recordSentPicture, replyContext } from '../pictureReplies';
import { closeOpen, openMessage, queuedOpenKey, takeCutOff, trackReply } from '../openMessages';
import { registerProgressPort } from '../jobProgress';
import { stopJob, takeJobNotices } from '../jobs';
import { continueById } from '../jobWords';
import { noteChannelState } from './outage';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const TELEGRAM_ACCOUNT = 'tic-telegram-bot-token';
const API = 'https://api.telegram.org';
const PAIRING_LASTS_MS = 60 * 60_000;
const PAIRING_TRIES = 5;
const POLL_SECONDS = 25;
const BACKOFF_START_MS = 2_000;
const BACKOFF_MAX_MS = 5 * 60_000;
// Alphabet without 0, O, 1, I so the code reads aloud clearly.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const TOKEN_SHAPE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

export type TelegramState = 'off' | 'running' | 'bad_token' | 'conflict' | 'offline' | 'stopped';

export interface TelegramStatus {
  /** A token is stored in the Keychain. */
  configured: boolean;
  /** An owner chat has been paired for this Tic. */
  paired: boolean;
  state: TelegramState;
  pairing: { pending: boolean; expiresAt?: number; locked?: boolean };
  username?: string;
  /** Set when the last poll failed, in plain words. */
  lastError?: string;
}

/** Everything the channel reaches out to. Tests replace these; production uses the real ones. */
/** Said once to the owner for a message that was cut off by a restart. */
const INTERRUPTED_WORDS = 'Tic restarted while working on your last message. Send it again if you still need it.';

export interface TelegramDeps {
  fetch: typeof fetch;
  keychain: Pick<SecretKeychain, 'get' | 'set' | 'remove'>;
  ask: typeof ask;
  answer: typeof answerApproval;
  now: () => number;
  /** Waits for ms unless the signal aborts first. Resolves either way. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Picture reader and speech to text for media messages. Left out in production, so the real ones are used. */
  media?: Pick<MediaDeps, 'describe' | 'transcribe'>;
}

interface PairingFile {
  salt: string;
  hash: string;
  expiresAt: number;
  wrong: number;
  /** Wrong tries by each chat, so a stranger guessing cannot lock the owner out. */
  by?: Record<string, number>;
}

interface TelegramUser { id: number; is_bot?: boolean; username?: string }
interface TelegramChat { id: number; type: string }
interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  /** The message this one replies to, when the person replied to one. */
  reply_to_message?: { message_id: number; text?: string };
  text?: string;
  caption?: string;
  forward_date?: number;
  forward_origin?: unknown;
  forward_from?: unknown;
  photo?: PhotoSize[];
  document?: FileRef;
  video?: unknown;
  audio?: unknown;
  voice?: FileRef;
  sticker?: unknown;
}
interface CallbackQuery { id: string; from: TelegramUser; data?: string; message?: { chat: TelegramChat; message_id: number; text?: string } }
interface Update { update_id: number; message?: TelegramMessage; callback_query?: CallbackQuery }

type ApiResult<T> = { ok: true; result: T } | { ok: false; code: number; description: string; retryAfter?: number };

/** A network failure. The message never includes the URL, because the URL carries the token. */
class NetworkError extends Error {}

const statusByTic = shared('telegram.status', () => new Map<string, { state: TelegramState; lastError?: string; username?: string }>());
const pollers = shared('telegram.pollers', () => new Map<string, { stop: () => void }>());

const defaults = (): TelegramDeps => ({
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
});

const withDeps = (overrides: Partial<TelegramDeps> = {}): TelegramDeps => ({ ...defaults(), ...overrides });

async function callApi<T>(deps: TelegramDeps, token: string, method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await deps.fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new NetworkError('network');
  }
  let json: { ok?: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
  try {
    json = await response.json();
  } catch {
    return { ok: false, code: response.status, description: `HTTP ${response.status}` };
  }
  if (json.ok && json.result !== undefined) return { ok: true, result: json.result };
  return {
    ok: false,
    code: json.error_code ?? response.status,
    description: json.description ?? 'Telegram refused the request',
    ...(json.parameters?.retry_after ? { retryAfter: json.parameters.retry_after } : {}),
  };
}

const pairingFile = (ticId: string) => path.join(ticFolder(ticId), 'telegram-pairing.json');
const offsetFile = (ticId: string) => path.join(ticFolder(ticId), 'telegram-offset.json');
const seenFile = (ticId: string) => path.join(ticFolder(ticId), 'telegram-seen.json');
/** How many handled update ids are remembered, so a replayed update is not answered twice. */
const SEEN_KEPT = 200;
/** A piece that fails for a slow-down or a dropped connection is tried again this many times in all. */
const SEND_TRIES = 3;
const SEND_WAIT_MS = 2_000;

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

function hashCode(code: string, salt: Buffer): Promise<Buffer> {
  return scrypt(code.toUpperCase(), salt, 32);
}

function newCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Makes a new pairing code for this Tic, valid for an hour. It replaces any earlier code. */
export async function startPairing(ticId: string, options: Partial<TelegramDeps> = {}): Promise<{ code: string; expiresAt: number }> {
  const deps = withDeps(options);
  const code = newCode();
  const salt = randomBytes(16);
  const expiresAt = deps.now() + PAIRING_LASTS_MS;
  await writeJsonFile(pairingFile(ticId), { salt: salt.toString('hex'), hash: (await hashCode(code, salt)).toString('hex'), expiresAt, wrong: 0 } satisfies PairingFile);
  return { code, expiresAt };
}

/** Checks a code typed in Telegram. Counts wrong tries; the pairing locks after five. */
async function checkPairing(ticId: string, typed: string, chatId: number, deps: TelegramDeps): Promise<'ok' | 'wrong' | 'expired' | 'locked' | 'none'> {
  const file = await readJsonFile<PairingFile>(pairingFile(ticId));
  if (!file) return 'none';
  const tried = file.by?.[chatId] ?? 0;
  // Five a chat, and fifty in all against guessing from many chats.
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
  file.by = { ...file.by, [chatId]: tried + 1 };
  await writeJsonFile(pairingFile(ticId), file);
  return tried + 1 >= PAIRING_TRIES ? 'locked' : 'wrong';
}

/** Splits plain text into pieces Telegram accepts. Counts characters, not bytes, so no emoji is cut in half. */
export function splitForTelegram(text: string, limit?: number): string[] {
  return splitFormatted({ text, entities: [] }, limit).map((piece) => piece.text);
}

async function readToken(deps: TelegramDeps): Promise<string | null> {
  return deps.keychain.get(TELEGRAM_ACCOUNT);
}

/** Stores the bot token in the Keychain after Telegram confirms it. Returns the bot's user name. */
export async function saveTelegramToken(token: string, options: Partial<TelegramDeps> = {}): Promise<{ username?: string }> {
  const deps = withDeps(options);
  const trimmed = token.trim();
  if (!TOKEN_SHAPE.test(trimmed)) throw new Error('That does not look like a bot token from BotFather.');
  const me = await callApi<TelegramUser>(deps, trimmed, 'getMe').catch(() => null);
  if (!me) throw new Error('Telegram could not be reached. Try again.');
  if (!me.ok) throw new Error(me.code === 401 ? 'Telegram did not accept that token.' : 'Telegram refused the token.');
  await deps.keychain.set(TELEGRAM_ACCOUNT, trimmed);
  return { username: me.result.username };
}

/**
 * A bot token written in the environment file (TIC_TELEGRAM_BOT_TOKEN) is taken into the Keychain once, for a Tic whose
 * Telegram was never set up. Removing Telegram in the app records that it is off, so it is not brought back.
 */
export async function adoptEnvToken(ticId: string, options: Partial<TelegramDeps> = {}): Promise<boolean> {
  const token = process.env.TIC_TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return false;
  const deps = withDeps(options);
  if ((await readSettings(ticId)).telegram !== undefined || (await readToken(deps))) return false;
  await saveTelegramToken(token, options);
  return true;
}

/** Forgets the token, the owner chat and any pairing code for this Tic. Stops the poller for it. */
export async function removeTelegram(ticId: string, options: Partial<TelegramDeps> = {}): Promise<void> {
  const deps = withDeps(options);
  pollers.get(ticId)?.stop();
  await deps.keychain.remove(TELEGRAM_ACCOUNT);
  await saveSettings(ticId, { telegram: { on: false } });
  await rm(pairingFile(ticId), { force: true });
  await rm(offsetFile(ticId), { force: true });
  await rm(seenFile(ticId), { force: true });
  statusByTic.delete(ticId);
}

export async function telegramStatus(ticId: string, options: Partial<TelegramDeps> = {}): Promise<TelegramStatus> {
  const deps = withDeps(options);
  const [token, settings, pairing] = await Promise.all([readToken(deps), readSettings(ticId), readJsonFile<PairingFile>(pairingFile(ticId))]);
  const live = statusByTic.get(ticId);
  const running = pollers.has(ticId);
  const state: TelegramState = live?.state ?? (running ? 'running' : token ? 'stopped' : 'off');
  const pending = !!pairing && pairing.expiresAt > deps.now() && pairing.wrong < PAIRING_TRIES;
  return {
    configured: !!token,
    paired: settings.telegram?.chatId !== undefined,
    state,
    pairing: { pending, ...(pairing ? { expiresAt: pairing.expiresAt } : {}), ...(pairing && pairing.wrong >= PAIRING_TRIES * 10 ? { locked: true } : {}) },
    ...(live?.username ? { username: live.username } : {}),
    ...(live?.lastError ? { lastError: live.lastError } : {}),
  };
}

/** Sends text to the owner's chat. Returns false when there is no token or no paired chat. */
/**
 * A checked file to the paired chat: a picture as a photo, anything else as a document. The size limit is checked by the
 * caller, who says so in words when a file is too large.
 */
export async function sendFileToOwner(ticId: string, file: Extract<CheckedFile, { ok: true }>, options: Partial<TelegramDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings] = await Promise.all([readToken(deps), readSettings(ticId)]);
  const chatId = settings.telegram?.chatId;
  if (!token || chatId === undefined) return false;
  if (file.size > limitMb('telegram', file.mime) * 1024 * 1024) return false;
  const picture = file.mime.startsWith('image/');
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append(picture ? 'photo' : 'document', new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.file.name);
  try {
    const response = await deps.fetch(`${API}/bot${token}/${picture ? 'sendPhoto' : 'sendDocument'}`, { method: 'POST', body: form });
    const json = (await response.json().catch(() => null)) as { ok?: boolean; result?: { message_id?: number } } | null;
    // The id Telegram gives the picture is kept, so a reply to it is about this picture.
    if (json?.ok === true && json.result?.message_id !== undefined) {
      await recordSentPicture(ticId, { channel: 'telegram', chat: String(chatId), messageId: String(json.result.message_id), path: file.file.path, name: file.file.name }).catch(() => undefined);
    }
    return json?.ok === true;
  } catch {
    return false;
  }
}

export async function sendToOwner(ticId: string, text: string, options: Partial<TelegramDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings] = await Promise.all([readToken(deps), readSettings(ticId)]);
  const chatId = settings.telegram?.chatId;
  if (!token || chatId === undefined) return false;
  return sendText(deps, token, chatId, text);
}

/**
 * Shows "typing" in the chat until the returned function is called. Telegram clears it after 5 seconds, so it is sent again
 * every 4. A failed call is ignored: the typing sign is only a sign.
 */
function showTyping(deps: TelegramDeps, token: string, chatId: number): () => void {
  const send = () => void callApi(deps, token, 'sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => null);
  send();
  const timer = setInterval(send, 4_000);
  return () => clearInterval(timer);
}

/** A string is read as Markdown. Words that are not Markdown, such as a file name in a refusal, are given ready-made. */
async function sendText(deps: TelegramDeps, token: string, chatId: number, message: string | Formatted, replyMarkup?: unknown): Promise<boolean> {
  // A diagram that can be drawn goes as a picture, in its place in the words; one that cannot stays as its source.
  const pieces: MessagePiece[] = typeof message === 'string' ? await messagePieces(message || ' ') : [{ kind: 'text', source: '' }];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    // Buttons go under the last piece only.
    const markup = i === pieces.length - 1 ? replyMarkup : undefined;
    if (piece.kind === 'diagram') {
      if (await sendPicture(deps, token, chatId, piece.png, markup)) continue;
      // The picture did not go: the source goes instead, so nothing is lost.
      if (!(await sendFormatted(deps, token, chatId, telegramMessage(`\`\`\`mermaid\n${piece.source}\n\`\`\``), markup))) return false;
      continue;
    }
    if (!(await sendFormatted(deps, token, chatId, typeof message === 'string' ? telegramMessage(piece.source) : message, markup))) return false;
  }
  return true;
}

async function sendFormatted(deps: TelegramDeps, token: string, chatId: number, message: Formatted, replyMarkup: unknown): Promise<boolean> {
  const parts = splitFormatted(message);
  for (let i = 0; i < parts.length; i++) {
    if (await sendPiece(deps, token, chatId, parts[i]!, i === parts.length - 1 ? replyMarkup : undefined)) continue;
    // A reply that stops part way, or never starts, is said so in words, rather than left to look finished.
    const words = i > 0 ? 'Tic’s reply was cut short. Ask again for the rest.' : 'Tic could not send its reply. Ask again in a moment.';
    await callApi(deps, token, 'sendMessage', { chat_id: chatId, text: words }).catch(() => null);
    return false;
  }
  return true;
}

/** A PNG as a photo, sent in the order of the words. Buttons go under it when it is the last piece. */
async function sendPicture(deps: TelegramDeps, token: string, chatId: number, png: Buffer, replyMarkup: unknown): Promise<boolean> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'diagram.png');
  if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
  try {
    const response = await deps.fetch(`${API}/bot${token}/sendPhoto`, { method: 'POST', body: form });
    const json = (await response.json().catch(() => null)) as { ok?: boolean } | null;
    return json?.ok === true;
  } catch {
    return false;
  }
}

async function sendPiece(deps: TelegramDeps, token: string, chatId: number, piece: Formatted, replyMarkup: unknown): Promise<boolean> {
  const send = (text: string, entities: Formatted['entities'], markup: unknown) => callApi<unknown>(deps, token, 'sendMessage', {
    chat_id: chatId,
    text,
    ...(entities.length ? { entities } : {}),
    disable_web_page_preview: true,
    ...(markup ? { reply_markup: markup } : {}),
  }).catch(() => null);
  let result = await send(piece.text, piece.entities, replyMarkup);
  // A slow-down (429), a server error or a dropped connection is not the words' fault: wait, then try the same piece again.
  for (let attempt = 1; !result?.ok && attempt < SEND_TRIES && (!result || result.code === 429 || result.code >= 500); attempt++) {
    await deps.sleep(result && !result.ok && result.retryAfter ? result.retryAfter * 1000 : SEND_WAIT_MS * attempt);
    result = await send(piece.text, piece.entities, replyMarkup);
  }
  if (result?.ok) return true;
  // Telegram answers 400 when it cannot take the formatting. The words still go, without it.
  if (!piece.entities.length || result?.code !== 400) return false;
  const plain = splitForTelegram(withoutFormatting(piece));
  for (let i = 0; i < plain.length; i++) {
    if (!(await send(plain[i]!, [], i === plain.length - 1 ? replyMarkup : undefined))?.ok) return false;
  }
  return true;
}

/** Keep and Forget for one learned fact. The words are the person's, so they are shown as written. */
const learnedKeyboard = (factId: string) => ({
  inline_keyboard: [[
    { text: 'Keep', callback_data: `lk:${factId}:k` },
    { text: 'Forget', callback_data: `lk:${factId}:f` },
  ]],
});

/** Facts Tic learned, one message each with Keep and Forget. Private facts never leave the Mac, so they are not sent. */
export async function sendLearnedToOwner(ticId: string, facts: LearnedFact[], options: Partial<TelegramDeps> = {}): Promise<boolean> {
  const deps = withDeps(options);
  const [token, settings] = await Promise.all([readToken(deps), readSettings(ticId)]);
  const chatId = settings.telegram?.chatId;
  if (!token || chatId === undefined) return false;
  const state = await readState(ticId);
  let sent = true;
  for (const fact of facts) {
    if (state.memory.find((item) => item.id === fact.id)?.private) continue;
    sent = (await sendText(deps, token, chatId, literalBlock('Learned:', fact.text), learnedKeyboard(fact.id))) && sent;
  }
  return sent;
}

const approvalKeyboard = (approvalId: string) => ({
  inline_keyboard: [[
    { text: 'Approve', callback_data: `ap:${approvalId}:y` },
    { text: 'Decline', callback_data: `ap:${approvalId}:n` },
  ]],
});

/** The code as sent: after /start (the app's link does this), or on its own, as people type it. */
function codeIn(text: string): string | null {
  const parts = text.trim().split(/\s+/);
  if (parts[0] === '/start') return parts.length === 2 ? parts[1]!.toUpperCase() : null;
  const alone = parts.length === 1 ? parts[0]!.toUpperCase() : '';
  return alone.length === CODE_LENGTH && [...alone].every((letter) => CODE_ALPHABET.includes(letter)) ? alone : null;
}

/** A code from a private chat, checked against the pending one. The code is the only way to set or change the owner. */
async function tryPairing(ticId: string, token: string, message: TelegramMessage, deps: TelegramDeps, quiet: boolean): Promise<void> {
  const code = codeIn(message.text ?? '');
  const chatId = message.chat.id;
  if (code === null) {
    // Pressing Start with no code, before anyone is paired, gets told what to send.
    if (!quiet && message.text?.trim() === '/start') await sendText(deps, token, chatId, 'Send me the pairing code from Tic’s settings.');
    return;
  }
  const verdict = await checkPairing(ticId, code, chatId, deps);
  if (verdict === 'ok') {
    await saveSettings(ticId, { telegram: { on: true, chatId } });
    await sendText(deps, token, chatId, 'Paired. Tic will answer here.');
    return;
  }
  // A stranger's wrong guesses get no reply; the lock after five tries stops them.
  if (quiet) return;
  if (verdict === 'wrong') await sendText(deps, token, chatId, 'That code is not right. Check the app and try again.');
  else if (verdict === 'locked') await sendText(deps, token, chatId, 'Too many wrong tries. Start pairing again in the app.');
  else if (verdict === 'expired') await sendText(deps, token, chatId, 'That code has run out. Start pairing again in the app.');
}

/** A reply still being made. The poll loop does not wait for it, so a stop sent meanwhile is read at once. */
interface Delivery { delivery: Promise<void> }
/** Updates whose reply is still being made in this process, keyed by Tic and update id. */
const inFlight = shared('telegram.inFlight', () => new Set<string>());

async function handleMessage(ticId: string, token: string, message: TelegramMessage, deps: TelegramDeps, key: string): Promise<Delivery | undefined> {
  if (message.chat.type !== 'private') return undefined;
  const chatId = message.chat.id;
  const owner = (await readSettings(ticId)).telegram?.chatId;

  if (owner === undefined) { await tryPairing(ticId, token, message, deps, false); return undefined; }
  // Any other chat is ignored silently, except that a valid code from it can take over the owner chat.
  if (owner !== chatId) { await tryPairing(ticId, token, message, deps, true); return undefined; }

  // A forwarded message or an attachment's caption is words someone else wrote.
  const forwarded = !!(message.forward_date || message.forward_origin || message.forward_from);
  const media = await takeMedia(token, message, forwarded, { ticId, fetch: deps.fetch, ...deps.media });
  if (media.kind === 'reply') {
    await sendText(deps, token, chatId, { text: media.text, entities: [] });
    return undefined;
  }

  let body: string;
  let facts: { private?: boolean; untrusted?: boolean };
  if (media.kind === 'message') {
    body = media.text;
    facts = media.facts;
  } else {
    body = (message.text ?? message.caption ?? '').trim();
    // A caption is the only words an attachment brings, so it counts as outside content.
    const fromCaption = message.text === undefined && message.caption !== undefined;
    facts = forwarded || fromCaption ? { untrusted: true } : {};
    if (!body) {
      await sendText(deps, token, chatId, 'I can read text, photos, PDFs, text files and voice notes. Other kinds of message are not read yet.');
      return undefined;
    }
  }
  // A reply to a picture is about that picture: Tic is told which one, beside the person's words.
  const replied = message.reply_to_message?.message_id;
  const about = await pictureForReply(ticId, 'telegram', String(chatId), replied === undefined ? undefined : String(replied));

  const started = deps.now();
  // Not awaited here: while Tic works, a stop or a change of direction is read as soon as it arrives.
  // A reply to a question quotes it: the quote is how the reply finds its question (serverQuestions.ts).
  const quoted = message.reply_to_message?.text;
  const handled = await channelMessage(ticId, body, 'telegram', facts, { sayFailure: true, replyTo: { channel: 'telegram', target: String(chatId) }, openKey: key, ...(quoted ? { quoted } : {}), ...(about ? { about: replyContext(about) } : {}) }, deps.ask);
  if (handled.text) await sendText(deps, token, chatId, handled.text);
  if (!handled.reply) return undefined;
  return { delivery: deliverReply(ticId, token, chatId, handled.reply, started, deps) };
}

/** Sends the reply when it is ready, with typing shown meanwhile, then the buttons for any approvals it asked for. */
async function deliverReply(ticId: string, token: string, chatId: number, reply: Promise<Entry | null>, started: number, deps: TelegramDeps): Promise<void> {
  const typing = showTyping(deps, token, chatId);
  try {
    // Told in words when the model fails, so the owner is not left with nothing; a Stop they pressed stays silent.
    const entry = await reply;
    if (entry?.text) await sendText(deps, token, chatId, entry.text);
  } finally {
    typing();
  }

  // Approvals asked for by this reply, sent with buttons so the person can answer here.
  const state = await readState(ticId);
  const waiting = state.approvals.filter((item: Approval) => item.status === 'waiting' && item.createdAt >= started);
  for (const item of waiting) {
    // Shown as written: read as Markdown, a command such as rm **/*.log would not be the one that runs.
    await sendText(deps, token, chatId, literalBlock('Waiting for your yes:', item.preview), approvalKeyboard(item.id));
  }
}

/**
 * Takes the buttons off a message once it is answered, and says the outcome under its words. Telegram cannot add a line
 * without the words it already has, so a message without them only loses its buttons. A failed edit changes nothing else.
 */
async function settleMessage(deps: TelegramDeps, token: string, chatId: number, message: { message_id: number; text?: string } | undefined, outcome: string): Promise<void> {
  if (!message) return;
  const words = message.text ? `${message.text}\n\n${outcome}` : undefined;
  const edited = words && words.length <= 4096 ? await callApi(deps, token, 'editMessageText', { chat_id: chatId, message_id: message.message_id, text: words, reply_markup: { inline_keyboard: [] } }).catch(() => null) : null;
  if (edited?.ok) return;
  await callApi(deps, token, 'editMessageReplyMarkup', { chat_id: chatId, message_id: message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => null);
}

/**
 * Whether an approval is settled, so its buttons may go: it was answered, it lapsed, or it is no longer there. One still
 * waiting (a Tic that is paused, a failed answer) keeps its buttons, so the owner can press them again.
 */
async function approvalSettled(ticId: string, approvalId: string, now: number): Promise<boolean> {
  const item = (await readState(ticId)).approvals.find((approval: Approval) => approval.id === approvalId);
  return !item || item.status !== 'waiting' || item.expiresAt <= now;
}

/** The Stop button under a job's message. */
const stopButtons = (jobId: string) => ({ inline_keyboard: [[{ text: 'Stop', callback_data: `js:${jobId}` }]] });

async function handleCallback(ticId: string, token: string, query: CallbackQuery, deps: TelegramDeps): Promise<void> {
  const settings = await readSettings(ticId);
  const owner = settings.telegram?.chatId;
  // Only the owner's own button presses count.
  if (owner === undefined || query.from.id !== owner || query.message?.chat.id !== owner) return;
  // A running job's Stop button: the job is stopped, and its message says so when it ends (jobProgress.ts).
  const stopMatch = /^js:(job_[A-Za-z0-9_-]{1,80})$/.exec(query.data ?? '');
  if (stopMatch) {
    const stopped = await stopJob(ticId, stopMatch[1] ?? '');
    await callApi(deps, token, 'answerCallbackQuery', { callback_query_id: query.id, text: stopped?.state === 'stopped' ? `Stopping ${stopped.name}.` : 'That job is not running.' }).catch(() => null);
    return;
  }
  // A restart notice's Continue button: the lost job starts again, and the answer goes to the owner's chat.
  const continueMatch = /^jb:(job_[A-Za-z0-9_-]{1,80})$/.exec(query.data ?? '');
  if (continueMatch) {
    const reply = await continueById(ticId, continueMatch[1] ?? '');
    await callApi(deps, token, 'answerCallbackQuery', { callback_query_id: query.id, text: (reply ?? 'That job is no longer waiting.').slice(0, 180) }).catch(() => null);
    if (reply) await sendText(deps, token, owner, reply).catch(() => false);
    return;
  }
  const learnedMatch = /^lk:([A-Za-z0-9_-]{1,80}):([kf])$/.exec(query.data ?? '');
  if (learnedMatch) {
    const factId = learnedMatch[1] ?? '';
    let removed: Awaited<ReturnType<typeof forgetLearned>> = null;
    const done = await (async () => {
      if (learnedMatch[2] === 'k') await keepLearned(ticId, factId);
      else removed = await forgetLearned(ticId, factId);
    })().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, why: error instanceof Error ? error.message : 'It could not be done.' }),
    );
    await callApi(deps, token, 'answerCallbackQuery', {
      callback_query_id: query.id,
      text: done.ok ? (learnedMatch[2] === 'k' ? 'Kept' : 'Forgotten') : done.why.slice(0, 180),
    }).catch(() => null);
    // Only a fact that was really kept or forgotten loses its buttons; a failed try keeps them.
    if (done.ok) await settleMessage(deps, token, owner, query.message, learnedMatch[2] === 'k' ? 'Kept.' : 'Forgotten.');
    // The app offers Undo for a forgotten fact; Telegram has buttons, so the same Undo is sent under the words.
    const taken = removed as Awaited<ReturnType<typeof forgetLearned>>;
    if (done.ok && taken) {
      offerUndo(ticId, { kind: 'forgotten', item: taken.item, learned: taken.learned }, `Forgot “${taken.item.text}”`);
      const undoToken = currentUndo(ticId)?.token;
      if (undoToken) {
        await sendText(deps, token, owner, literalBlock('Forgotten:', taken.item.text), { inline_keyboard: [[{ text: 'Undo', callback_data: `mu:${undoToken}` }]] });
      }
    }
    return;
  }
  const undoMatch = /^mu:([a-f0-9]{32})$/.exec(query.data ?? '');
  if (undoMatch) {
    const result = await undoMemory(ticId, undoMatch[1] ?? '');
    await callApi(deps, token, 'answerCallbackQuery', {
      callback_query_id: query.id,
      text: result.ok ? 'Put back' : result.why.slice(0, 180),
    }).catch(() => null);
    if (result.ok) await settleMessage(deps, token, owner, query.message, 'Put back.');
    return;
  }
  const match = /^ap:([A-Za-z0-9_-]{1,80}):([yn])$/.exec(query.data ?? '');
  if (!match) return;
  const result = await deps.answer(ticId, match[1] ?? '', match[2] === 'y', false, 'telegram');
  await callApi(deps, token, 'answerCallbackQuery', {
    callback_query_id: query.id,
    text: result.ok ? (match[2] === 'y' ? 'Approved. Tic is doing it now.' : 'Declined. Tic will not do it.') : (result.why ?? 'That was already answered.').slice(0, 180),
  }).catch(() => null);
  // The buttons go only when the approval is settled. A paused or failed answer leaves it waiting, with its buttons.
  if (!(await approvalSettled(ticId, match[1] ?? '', deps.now()))) return;
  await settleMessage(deps, token, owner, query.message, result.ok ? (match[2] === 'y' ? 'Approved.' : 'Declined.') : (result.why ?? 'That was already answered.'));
}

/** Takes an update once: seen before, it is skipped. Its answer is open until it is sent (openMessages.ts). */
async function claimUpdate(ticId: string, updateId: number, chatId: number | undefined): Promise<'new' | 'done'> {
  const saved = await readJsonFile<{ ids: number[] }>(seenFile(ticId));
  const seen = saved?.ids ?? [];
  if (seen.includes(updateId)) return 'done';
  await writeJsonFile(seenFile(ticId), { ids: [...seen, updateId].slice(-SEEN_KEPT) });
  if (chatId !== undefined) await openMessage(ticId, { key: `tg:${updateId}`, channel: 'telegram', target: String(chatId), at: Date.now() });
  return 'new';
}

async function closeUpdate(ticId: string, updateId: number): Promise<void> {
  await closeOpen(ticId, `tg:${updateId}`);
}

/** Tells the owner, in their own chat, that a message could not be handled, so no message goes unanswered in silence. */
async function sayUnhandled(ticId: string, token: string, update: Update, deps: TelegramDeps, words = 'That message could not be handled. Send it again in a moment.'): Promise<void> {
  const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
  if (chatId === undefined || (await readSettings(ticId)).telegram?.chatId !== chatId) return;
  await sendText(deps, token, chatId, words).catch(() => false);
}

async function readOffset(ticId: string): Promise<number> {
  return (await readJsonFile<{ offset: number }>(offsetFile(ticId)))?.offset ?? 0;
}

/**
 * Starts the poller for one Tic. Returns a stop function. Only one poller runs per Tic; a second call returns the first one's stop.
 * 401 stops it (bad token). 409 and network errors back off and try again, with the wait doubling up to five minutes.
 */
export function startTelegram(ticId: string, options: Partial<TelegramDeps> = {}): () => void {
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
  void pollLoop(ticId, deps, controller.signal);
  return stop;
}

async function pollLoop(ticId: string, deps: TelegramDeps, signal: AbortSignal): Promise<void> {
  let backoff = BACKOFF_START_MS;
  const fail = (state: TelegramState, lastError: string) => {
    statusByTic.set(ticId, { ...statusByTic.get(ticId), state, lastError });
    void noteChannelState(ticId, 'telegram', state, lastError);
  };
  const wait = async (ms: number) => { await deps.sleep(ms, signal); };

  const token = await readToken(deps).catch(() => null);
  if (!token) {
    fail('off', 'No bot token is stored on this Mac.');
    pollers.delete(ticId);
    return;
  }
  // A reply to a message queued before a restart goes back to its chat through this poller.
  registerChannelSender('telegram', ticId, (target, text) => sendText(deps, token, Number(target), text).then(() => undefined));
  // A job's progress is one message here, edited in place as it goes (jobProgress.ts). Telegram keeps edits about three seconds apart.
  // A running job's message has a Stop button; a finished one has none (its button is removed by the last edit).
  registerProgressPort('telegram', ticId, {
    gapMs: 3_000,
    send: async (target, text, options) => {
      const res = await callApi<{ message_id: number }>(deps, token, 'sendMessage', { chat_id: Number(target), text, reply_markup: stopButtons(options.jobId) });
      return res.ok ? String(res.result.message_id) : undefined;
    },
    edit: async (target, ref, text, options) => (await callApi(deps, token, 'editMessageText', { chat_id: Number(target), message_id: Number(ref), text, reply_markup: options.live ? stopButtons(options.jobId) : { inline_keyboard: [] } })).ok,
  });
  // Messages open when the last process ended: those still in Tic's queue are answered as usual; the rest are said once here.
  const owner = (await readSettings(ticId)).telegram?.chatId;
  for (const cut of await takeCutOff(ticId, 'telegram', (key) => queuedOpenKey(ticId, key)).catch(() => [])) {
    if (owner !== undefined && String(owner) === cut.target) await sendText(deps, token, owner, INTERRUPTED_WORDS).catch(() => false);
  }
  // One notice per job cut off by a restart, with Continue where the chat can offer it (jobs.ts).
  for (const notice of await takeJobNotices(ticId, 'telegram').catch(() => [])) {
    if (owner === undefined || String(owner) !== notice.job.channel?.target) continue;
    const markup = notice.continuable ? { inline_keyboard: [[{ text: 'Continue', callback_data: `jb:${notice.job.id}` }]] } : undefined;
    await sendText(deps, token, owner, notice.text, markup).catch(() => false);
  }
  const me = await callApi<TelegramUser>(deps, token, 'getMe', {}, signal).catch(() => null);
  if (signal.aborted) return;
  if (me?.ok) { statusByTic.set(ticId, { state: 'running', username: me.result.username }); void noteChannelState(ticId, 'telegram', 'running'); }
  else if (me && !me.ok && me.code === 401) { fail('bad_token', 'Telegram did not accept the stored token.'); pollers.delete(ticId); return; }

  while (!signal.aborted) {
    try {
      const offset = await readOffset(ticId);
      const res = await callApi<Update[]>(deps, token, 'getUpdates', { offset, timeout: POLL_SECONDS, allowed_updates: ['message', 'callback_query'] }, signal);
      if (signal.aborted) return;
      if (!res.ok) {
        if (res.code === 401) { fail('bad_token', 'Telegram did not accept the stored token.'); pollers.delete(ticId); return; }
        if (res.code === 409) { fail('conflict', 'Another copy is reading this bot. Tic will keep trying.'); await wait(backoff); backoff = Math.min(backoff * 2, BACKOFF_MAX_MS); continue; }
        if (res.code === 429 && res.retryAfter) { fail('offline', 'Telegram asked us to slow down.'); await wait(res.retryAfter * 1000); continue; }
        fail('offline', `Telegram said: ${res.description.slice(0, 120)}`);
        await wait(backoff); backoff = Math.min(backoff * 2, BACKOFF_MAX_MS); continue;
      }
      backoff = BACKOFF_START_MS;
      statusByTic.set(ticId, { ...statusByTic.get(ticId), state: 'running', lastError: undefined });
      void noteChannelState(ticId, 'telegram', 'running');
      for (const update of res.result) {
        if (signal.aborted) return;
        // Claimed before it is handled: a restart in the middle of a turn then skips it, rather than answering it twice.
        // Still being answered in this process: a second delivery of it is skipped, not reported as interrupted.
        const flightKey = `${ticId}:${update.update_id}`;
        if (inFlight.has(flightKey)) continue;
        const claim = await claimUpdate(ticId, update.update_id, update.message?.chat.id ?? update.callback_query?.message?.chat.id);
        if (claim === 'new') {
          let delivery: Promise<void> | undefined;
          try {
            if (update.message) delivery = (await handleMessage(ticId, token, update.message, deps, `tg:${update.update_id}`))?.delivery;
            else if (update.callback_query) await handleCallback(ticId, token, update.callback_query, deps);
          } catch (error) {
            // One bad update must not stop the others; the error text is kept short and never shows the token.
            fail('running', `A message could not be handled: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 120)}`);
            await sayUnhandled(ticId, token, update, deps).catch(() => undefined);
          }
          // A reply still being made closes the update when it is sent; a restart in the meantime says so once.
          if (delivery) {
            inFlight.add(flightKey);
            // A reply that failed is said to the owner, as an unhandled message is.
            const sent = delivery
              .catch(() => sayUnhandled(ticId, token, update, deps).catch(() => undefined))
              .then(() => closeUpdate(ticId, update.update_id))
              .finally(() => inFlight.delete(flightKey));
            trackReply(ticId, sent);
          } else await closeUpdate(ticId, update.update_id);
        }
        // Moves past the update once it is handled, so a restart does not fetch it again.
        await writeJsonFile(offsetFile(ticId), { offset: update.update_id + 1 });
      }
    } catch (error) {
      if (signal.aborted) return;
      const network = error instanceof NetworkError;
      fail('offline', network ? 'Telegram could not be reached. Tic will keep trying.' : 'The poll failed. Tic will keep trying.');
      await wait(backoff); backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }
}

