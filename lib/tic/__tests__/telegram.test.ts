import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleOpen } from '../openMessages';
import { adoptEnvToken, removeTelegram, saveTelegramToken, sendFileToOwner, sendLearnedToOwner, sendToOwner, splitForTelegram, startPairing, startTelegram, telegramStatus, type TelegramDeps } from '../channels/telegram';
import { endTurn, startTurn } from '../live';
import { readSettings, saveSettings } from '../settings';
import { readThread, ticFolder } from '../store';
import type { Approval, Entry } from '../types';

const TIC = 'tic_test';
const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const OWNER = 4242;
const STRANGER = 9999;

let stateDir: string;
let stops: Array<() => void> = [];
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-telegram-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  // Replies still being made write their last lines before the folder is taken away.
  await settleOpen();
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Call { method: string; body: Record<string, any> }

/** A fake Telegram. `reply` decides each answer; the fetch honours the abort signal so a stopped poller ends. */
function fakeTelegram(reply: (method: string, body: Record<string, any>, call: number) => Response | 'hang' = () => ok({})) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split('/').pop() ?? '';
    const body = init?.body instanceof FormData ? Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `file:${(v as File).name}`])) : JSON.parse(String(init?.body ?? '{}'));
    calls.push({ method, body });
    const outcome = reply(method, body, calls.filter((call) => call.method === method).length);
    if (outcome !== 'hang') return outcome;
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  }) as unknown as typeof fetch;
  return { fetchFn, calls, of: (method: string) => calls.filter((call) => call.method === method) };
}

const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
const fail = (code: number, description: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ ok: false, error_code: code, description, ...extra }), { status: code });

function fakeKeychain() {
  const values = new Map<string, string>();
  return {
    values,
    get: async (account: string) => values.get(account) ?? null,
    set: async (account: string, value: string) => void values.set(account, value),
    remove: async (account: string) => void values.delete(account),
  };
}

function deps(over: Partial<TelegramDeps> & { telegram?: ReturnType<typeof fakeTelegram> } = {}) {
  const keychain = fakeKeychain();
  const telegram = over.telegram ?? fakeTelegram();
  const replies: Entry = { id: 'e1', at: 1, role: 'tic', text: 'Here you go.' };
  const asks: Array<{ text: string; via: string; facts: unknown }> = [];
  const answers: Array<[string, string, boolean, boolean, string]> = [];
  const base: TelegramDeps = {
    fetch: telegram.fetchFn,
    keychain,
    ask: async (_ticId, text, via, facts) => {
      asks.push({ text, via, facts });
      return replies;
    },
    answer: async (ticId, approvalId, yes, remember, via) => {
      answers.push([ticId, approvalId, yes, remember, via]);
      return { ok: true };
    },
    now: () => Date.now(),
    sleep: async () => undefined,
  };
  return { ...base, ...over, keychain, telegram, asks, answers, replies } as TelegramDeps & { keychain: typeof keychain; telegram: typeof telegram; asks: typeof asks; answers: typeof answers; replies: Entry };
}

async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const privateMessage = (updateId: number, chatId: number, text: string, extra: Record<string, unknown> = {}) => ({
  update_id: updateId,
  message: { message_id: updateId, from: { id: chatId, is_bot: false }, chat: { id: chatId, type: 'private' }, text, ...extra },
});

function servingBatches(batches: unknown[][], extra?: (method: string, body: Record<string, any>) => Response | undefined) {
  return fakeTelegram((method, body, call) => {
    const custom = extra?.(method, body);
    if (custom) return custom;
    if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'tic_test_bot' });
    if (method === 'getUpdates') return call <= batches.length ? ok(batches[call - 1]) : 'hang';
    return ok({});
  });
}

async function runBatches(batches: unknown[][], over: Partial<TelegramDeps> = {}) {
  const telegram = servingBatches(batches);
  const d = deps({ telegram, ...over });
  await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
  await d.keychain.set('tic-telegram-bot-token', TOKEN);
  stops.push(startTelegram(TIC, d));
  await until(() => telegram.of('getUpdates').length >= batches.length + 1);
  return { d, telegram };
}

describe('splitting long replies', () => {
  it('cuts text into pieces of at most 4096 characters, without splitting a character', () => {
    const text = '😀'.repeat(5000) + 'x'.repeat(10);
    const pieces = splitForTelegram(text);
    expect(pieces.length).toBe(2);
    for (const piece of pieces) expect(Array.from(piece).length).toBeLessThanOrEqual(4096);
    expect(pieces.join('')).toBe(text);
  });

  it('sends a short reply as one piece', () => {
    expect(splitForTelegram('hello')).toEqual(['hello']);
  });
});

describe('pairing', () => {
  it('makes an 8-character code and keeps only a salted hash on disk', async () => {
    const d = deps();
    const { code, expiresAt } = await startPairing(TIC, d);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(expiresAt - Date.now()).toBeGreaterThan(59 * 60_000);
    const stored = await readFile(path.join(ticFolder(TIC), 'telegram-pairing.json'), 'utf8');
    expect(stored).not.toContain(code);
  });

  it('makes the first private chat that sends the code the owner, and says so', async () => {
    const { code } = await startPairing(TIC, deps());
    const paired = servingBatches([[privateMessage(10, OWNER, `/start ${code}`)]]);
    const d = deps({ telegram: paired });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => paired.of('sendMessage').length >= 1);
    expect((await readSettings(TIC)).telegram?.chatId).toBe(OWNER);
    expect(paired.of('sendMessage')[0]!.body).toMatchObject({ chat_id: OWNER, text: 'Paired. Tic will answer here.' });
  });

  it('locks a chat after five wrong tries, even with the right code from it afterwards, but not the owner', async () => {
    const { code } = await startPairing(TIC, deps());
    const wrong = Array.from({ length: 5 }, (_, i) => privateMessage(20 + i, STRANGER, '/start ZZZZZZZZ'));
    const telegram = servingBatches([[...wrong, privateMessage(30, STRANGER, `/start ${code}`)]]);
    const d = deps({ telegram });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('getUpdates').length >= 2);
    expect((await readSettings(TIC)).telegram?.chatId).toBeUndefined();
    const status = await telegramStatus(TIC, deps());
    expect(status.paired).toBe(false);
  });

  it('refuses a code after it has run out', async () => {
    const now = Date.now();
    const { code } = await startPairing(TIC, deps({ now: () => now }));
    const telegram = servingBatches([[privateMessage(40, OWNER, `/start ${code}`)]]);
    const d = deps({ telegram, now: () => now + 61 * 60_000 });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').length >= 1);
    expect(telegram.of('sendMessage')[0]!.body.text).toContain('run out');
    expect((await readSettings(TIC)).telegram?.chatId).toBeUndefined();
  });

  it('ignores other chats silently once an owner is set', async () => {
    const { telegram } = await runBatches([[privateMessage(50, STRANGER, 'Hi there'), privateMessage(51, OWNER, 'Hello')]]);
    expect(telegram.of('sendMessage').every((call) => call.body.chat_id === OWNER)).toBe(true);
  });
});

describe('owner messages', () => {
  it('sends the owner text to ask and posts the reply back', async () => {
    const { d, telegram } = await runBatches([[privateMessage(60, OWNER, 'What is on today?')]]);
    expect(d.asks).toEqual([{ text: 'What is on today?', via: 'telegram', facts: {} }]);
    expect(telegram.of('sendMessage').at(-1)?.body).toMatchObject({ chat_id: OWNER, text: 'Here you go.' });
  });

  it('marks forwarded messages untrusted', async () => {
    const { d } = await runBatches([[privateMessage(61, OWNER, 'Look at this', { forward_date: 1 })]]);
    expect(d.asks[0]!.facts).toEqual({ untrusted: true });
  });

  it('marks an attachment caption untrusted, and asks for words when there are none', async () => {
    const { d, telegram } = await runBatches([
      // Photos, documents and voice notes are read (telegramMedia tests); a video is not, so only its caption is left.
      [{ update_id: 62, message: { message_id: 62, chat: { id: OWNER, type: 'private' }, caption: 'Invoice attached', video: { file_id: 'x' } } }],
      [{ update_id: 63, message: { message_id: 63, chat: { id: OWNER, type: 'private' }, video: { file_id: 'y' } } }],
    ]);
    expect(d.asks).toHaveLength(1);
    expect(d.asks[0]!).toMatchObject({ text: 'Invoice attached', facts: { untrusted: true } });
    expect(telegram.of('sendMessage').some((call) => String(call.body.text).includes('I can read text, photos'))).toBe(true);
  });

  it('sends approvals that a reply left waiting, with Approve and Decline buttons', async () => {
    const approval: Approval = { id: 'apr_abc123', tool: 'mail_send', kind: 'send', input: {}, digest: 'd', preview: 'Send to sam@example.com: hi', why: 'sending', canRemember: false, createdAt: Date.now() + 1_000, expiresAt: Date.now() + 60_000, status: 'waiting' };
    const d = deps({ telegram: servingBatches([[privateMessage(64, OWNER, 'send it')]]) });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    const { updateState } = await import('../store');
    await updateState(TIC, (state) => { state.approvals.push(approval); });
    stops.push(startTelegram(TIC, d));
    await until(() => d.telegram.of('sendMessage').some((call) => call.body.reply_markup));
    const sent = d.telegram.of('sendMessage').find((call) => call.body.reply_markup)!;
    expect(sent.body.text).toContain('Send to sam@example.com');
    expect(sent.body.reply_markup.inline_keyboard[0]).toEqual([
      { text: 'Approve', callback_data: 'ap:apr_abc123:y' },
      { text: 'Decline', callback_data: 'ap:apr_abc123:n' },
    ]);
  });

  it('answers an approval press only from the owner', async () => {
    const press = (from: number) => ({ update_id: 70 + from % 10, callback_query: { id: `cb${from}`, from: { id: from }, data: 'ap:apr_abc123:y', message: { chat: { id: OWNER, type: 'private' }, message_id: 1 } } });
    const { d, telegram } = await runBatches([[press(STRANGER), press(OWNER)]]);
    expect(d.answers).toEqual([[TIC, 'apr_abc123', true, false, 'telegram']]);
    expect(telegram.of('answerCallbackQuery')).toHaveLength(1);
    expect(telegram.of('answerCallbackQuery')[0]!.body.callback_query_id).toBe('cb4242');
  });
});

describe('learned facts on Telegram', () => {
  it('sends each shared learned fact with Keep and Forget, and never a private one', async () => {
    const telegram = servingBatches([]);
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    const { updateState } = await import('../store');
    await updateState(TIC, (state) => {
      state.memory.push({ id: 'm_trains', text: 'You prefer trains', at: 1, origin: 'tic' });
      state.memory.push({ id: 'm_bank', text: 'Ana is the accountant', at: 1, origin: 'tic', private: true });
    });

    const sent = await sendLearnedToOwner(TIC, [
      { id: 'm_trains', text: 'You prefer trains', from: ['e1'] },
      { id: 'm_bank', text: 'Ana is the accountant', from: ['e1'] },
    ], d);

    expect(sent).toBe(true);
    const lines = telegram.of('sendMessage');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.body.text).toContain('You prefer trains');
    expect(lines[0]!.body.text).not.toContain('accountant');
    expect(lines[0]!.body.reply_markup.inline_keyboard[0]).toEqual([
      { text: 'Keep', callback_data: 'lk:m_trains:k' },
      { text: 'Forget', callback_data: 'lk:m_trains:f' },
    ]);
  });

  it('keeps a fact when the owner presses Keep, and ignores a press from anyone else', async () => {
    const { appendEntry, readState, updateState } = await import('../store');
    await updateState(TIC, (state) => { state.memory.push({ id: 'm_trains', text: 'You prefer trains', at: 1, origin: 'tic' }); });
    await appendEntry(TIC, { role: 'tic', text: 'Noted.', learned: [{ id: 'm_trains', text: 'You prefer trains', from: ['e1'] }] });
    const press = (from: number, data: string) => ({ update_id: 80 + from % 10, callback_query: { id: `lk${from}`, from: { id: from }, data, message: { chat: { id: OWNER, type: 'private' }, message_id: 1 } } });
    const { telegram } = await runBatches([[press(STRANGER, 'lk:m_trains:k'), press(OWNER, 'lk:m_trains:k')]]);

    expect((await readState(TIC)).memory[0]!.origin).toBe('you');
    expect((await readThread(TIC)).find((entry) => entry.learned)!.learned![0]!.decided).toBe('kept');
    expect(telegram.of('answerCallbackQuery').map((call) => call.body.text)).toEqual(['Kept']);
  });
});

describe('buttons after an answer on Telegram', () => {
  const pressOn = (text: string, data: string) => ({ update_id: 90, callback_query: { id: 'cbx', from: { id: OWNER }, data, message: { message_id: 555, text, chat: { id: OWNER, type: 'private' } } } });
  const approvalText = 'Waiting for your yes:\n\nsend 10 files';

  it('takes the buttons off an answered approval and says the outcome under its words', async () => {
    const { telegram } = await runBatches([[pressOn(approvalText, 'ap:apr_abc123:y')]]);
    await until(() => telegram.of('editMessageText').length === 1);
    const edit = telegram.of('editMessageText')[0]!.body;
    expect(edit).toMatchObject({ chat_id: OWNER, message_id: 555, reply_markup: { inline_keyboard: [] } });
    expect(edit.text).toBe(`${approvalText}\n\nApproved.`);
  });

  it('still gives the answer when the message cannot be edited', async () => {
    const telegram = servingBatches([[pressOn(approvalText, 'ap:apr_abc123:y')]], (method) => (method.startsWith('edit') ? fail(400, 'Bad Request: message can\'t be edited') : undefined));
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('editMessageReplyMarkup').length === 1);
    expect(d.answers).toEqual([[TIC, 'apr_abc123', true, false, 'telegram']]);
    expect(telegram.of('answerCallbackQuery')).toHaveLength(1);
  });

  it('says in words that an approval was already answered, and removes its buttons', async () => {
    const telegram = servingBatches([[pressOn(approvalText, 'ap:apr_abc123:n')]], (method) => (method === 'editMessageText' ? fail(400, 'message is not modified') : undefined));
    const d = deps({ telegram, answer: async () => ({ ok: false, why: 'That was already answered.' }) });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('editMessageReplyMarkup').length === 1);
    expect(telegram.of('editMessageReplyMarkup')[0]!.body).toMatchObject({ message_id: 555, reply_markup: { inline_keyboard: [] } });
    expect(telegram.of('answerCallbackQuery')[0]!.body.text).toBe('That was already answered.');
  });
});

describe('approval buttons that were not settled', () => {
  const approvalAt = (status: Approval['status']): Approval => ({ id: 'apr_abc123', tool: 'mail_send', kind: 'send', input: {}, digest: 'd', preview: 'Send to sam', why: 'sending', canRemember: false, createdAt: 1, expiresAt: Date.now() + 60_000, status });
  const press = () => ({ update_id: 91, callback_query: { id: 'cbu', from: { id: OWNER }, data: 'ap:apr_abc123:y', message: { message_id: 556, text: 'Waiting for your yes:\n\nsend 10 files', chat: { id: OWNER, type: 'private' } } } });

  async function pressedWith(status: Approval['status'], answer: { ok: boolean; why?: string }) {
    const { updateState } = await import('../store');
    await updateState(TIC, (state) => { state.approvals.push(approvalAt(status)); });
    const telegram = servingBatches([[press()]]);
    const d = deps({ telegram, answer: async () => answer });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('answerCallbackQuery').length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    return telegram;
  }

  it('keeps the buttons of an approval that is still waiting when the answer is refused, such as while Tic is paused', async () => {
    const telegram = await pressedWith('waiting', { ok: false, why: 'Tic is paused. Unpause it to carry on.' });
    expect(telegram.of('answerCallbackQuery')[0]!.body.text).toBe('Tic is paused. Unpause it to carry on.');
    expect(telegram.of('editMessageText')).toHaveLength(0);
    expect(telegram.of('editMessageReplyMarkup')).toHaveLength(0);
  });

  it('takes the buttons off an approval that was answered before', async () => {
    const telegram = await pressedWith('approved', { ok: false, why: 'That was already answered.' });
    expect(telegram.of('editMessageText')).toHaveLength(1);
    expect(telegram.of('editMessageText')[0]!.body.text).toMatch(/That was already answered\.$/);
  });
});

describe('typing on Telegram', () => {
  it('shows typing when a message is taken, again every 4 seconds, and stops once the reply is sent', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let taken = false;
      const telegram = servingBatches([[privateMessage(1, OWNER, 'hello')]]);
      const d = deps({ telegram, ask: async () => { taken = true; await gate; return { id: 'e2', at: 2, role: 'tic', text: 'Hi.' }; } });
      await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
      await d.keychain.set('tic-telegram-bot-token', TOKEN);
      stops.push(startTelegram(TIC, d));
      await until(() => taken);
      const typing = () => telegram.of('sendChatAction');
      expect(typing()).toHaveLength(1);
      expect(typing()[0]!.body).toMatchObject({ chat_id: OWNER, action: 'typing' });
      vi.advanceTimersByTime(4_000);
      expect(typing()).toHaveLength(2);
      release();
      await until(() => telegram.of('sendMessage').some((call) => call.body.text === 'Hi.'));
      const after = typing().length;
      vi.advanceTimersByTime(12_000);
      expect(typing()).toHaveLength(after);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('token and status', () => {
  it('rejects a malformed token without calling Telegram', async () => {
    const telegram = fakeTelegram();
    await expect(saveTelegramToken('not a token', deps({ telegram }))).rejects.toThrow('BotFather');
    expect(telegram.calls).toHaveLength(0);
  });

  it('stores a confirmed token in the Keychain only, never in a file', async () => {
    const d = deps({ telegram: fakeTelegram((method) => (method === 'getMe' ? ok({ id: 1, username: 'tic_test_bot' }) : ok({}))) });
    const { username } = await saveTelegramToken(TOKEN, d);
    expect(username).toBe('tic_test_bot');
    expect(d.keychain.values.get('tic-telegram-bot-token')).toBe(TOKEN);
    const status = await telegramStatus(TIC, d);
    expect(status).toMatchObject({ configured: true, paired: false, state: 'stopped' });
    const everything = JSON.stringify(status) + (await readFile(path.join(ticFolder(TIC), 'settings.json'), 'utf8').catch(() => ''));
    expect(everything).not.toContain(TOKEN);
  });

  it('refuses a token Telegram does not accept', async () => {
    const d = deps({ telegram: fakeTelegram(() => fail(401, 'Unauthorized')) });
    await expect(saveTelegramToken(TOKEN, d)).rejects.toThrow('did not accept');
    expect(d.keychain.values.size).toBe(0);
  });

  it('forgets the token and the owner chat on remove', async () => {
    const d = deps();
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await removeTelegram(TIC, d);
    expect(d.keychain.values.size).toBe(0);
    expect((await readSettings(TIC)).telegram?.chatId).toBeUndefined();
    expect(await telegramStatus(TIC, d)).toMatchObject({ configured: false, paired: false, state: 'off' });
  });
});

describe('sending to the owner', () => {
  it('returns false with no token or no paired chat', async () => {
    const d = deps();
    expect(await sendToOwner(TIC, 'hello', d)).toBe(false);
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    expect(await sendToOwner(TIC, 'hello', d)).toBe(false);
  });

  it('sends in pieces to the paired chat', async () => {
    const telegram = fakeTelegram();
    const d = deps({ telegram });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    expect(await sendToOwner(TIC, 'a'.repeat(5000), d)).toBe(true);
    expect(telegram.of('sendMessage').map((call) => call.body.text.length)).toEqual([4096, 904]);
  });
});

describe('polling errors', () => {
  async function pollWith(reply: (method: string, body: Record<string, any>, call: number) => Response | 'hang', ready: (telegram: ReturnType<typeof fakeTelegram>) => boolean) {
    const telegram = fakeTelegram(reply);
    const sleeps: number[] = [];
    const d = deps({ telegram, sleep: async (ms) => { sleeps.push(ms); } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => ready(telegram));
    return { telegram, sleeps, d };
  }

  it('stops on 401 and reports a bad token without a retry', async () => {
    const { telegram, sleeps } = await pollWith((method) => (method === 'getUpdates' ? fail(401, 'Unauthorized') : ok({})), (t) => t.of('getUpdates').length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(telegram.of('getUpdates')).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
    expect((await telegramStatus(TIC, deps())).state).toBe('bad_token');
  });

  it('backs off and keeps trying on 409 (another poller)', async () => {
    const { sleeps, telegram } = await pollWith((method) => (method === 'getUpdates' ? fail(409, 'Conflict: terminated by other getUpdates request') : ok({})), (t) => t.of('getUpdates').length >= 3);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
    expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!);
    expect(telegram.of('getUpdates').length).toBeGreaterThanOrEqual(3);
  });

  it('backs off on a network error and never shows the token in the status', async () => {
    const network = (async () => { throw new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/getUpdates`); }) as unknown as typeof fetch;
    const d = deps({ sleep: async () => undefined });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    const sleeps: number[] = [];
    d.sleep = async (ms) => { sleeps.push(ms); };
    d.fetch = network;
    stops.push(startTelegram(TIC, d));
    await until(() => sleeps.length >= 2);
    const status = await telegramStatus(TIC, d);
    expect(status.state).toBe('offline');
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });

  it('stops polling when the returned stop function is called', async () => {
    const telegram = servingBatches([]);
    const d = deps({ telegram });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    const stop = startTelegram(TIC, d);
    await until(() => telegram.of('getUpdates').length >= 1);
    stop();
    const before = telegram.of('getUpdates').length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(telegram.of('getUpdates').length).toBe(before);
  });
});

describe('a token from the environment file', () => {
  it('is taken once, and not again after Telegram is removed in the app', async () => {
    const d = deps({ telegram: servingBatches([]) });
    vi.stubEnv('TIC_TELEGRAM_BOT_TOKEN', TOKEN);
    expect(await adoptEnvToken(TIC, d)).toBe(true);
    expect(await d.keychain.get('tic-telegram-bot-token')).toBe(TOKEN);
    await removeTelegram(TIC, d);
    expect(await adoptEnvToken(TIC, d)).toBe(false);
    expect(await d.keychain.get('tic-telegram-bot-token')).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe('pairing by the code alone', () => {
  it('pairs when the code is sent on its own, in any case, as people type it', async () => {
    const d = deps({ telegram: servingBatches([]) });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    const { code } = await startPairing(TIC, d);
    const next = deps({ telegram: servingBatches([[privateMessage(90, OWNER, code.toLowerCase())]]) });
    await next.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, next));
    await until(() => next.telegram.of('sendMessage').length > 0);
    expect(String(next.telegram.of('sendMessage')[0]!.body.text)).toContain('Paired');
  });
});

describe('replies and updates that go wrong', () => {
  it('waits for Telegram to say when to try again, and sends the rest of a long reply', async () => {
    const long = `${'a'.repeat(4000)} ${'b'.repeat(300)}`;
    let refused = false;
    const telegram = servingBatches([[privateMessage(1, OWNER, 'hi')]], (method, body) => {
      if (method !== 'sendMessage' || !String(body.text).includes('bbb')) return undefined;
      if (refused) return undefined;
      refused = true;
      return fail(429, 'Too Many Requests: retry after 2', { parameters: { retry_after: 2 } });
    });
    const sleeps: number[] = [];
    const d = deps({ telegram, ask: async () => ({ id: 'e2', at: 1, role: 'tic', text: long }), sleep: async (ms) => { sleeps.push(ms); } });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').length >= 3);
    expect(sleeps).toContain(2000);
    expect(telegram.of('sendMessage').at(-1)!.body.text).toContain('bbb');
  });

  it('tells the owner when a long reply could not be finished', async () => {
    const long = `${'a'.repeat(4000)} ${'b'.repeat(300)}`;
    const telegram = servingBatches([[privateMessage(1, OWNER, 'hi')]], (method, body) => {
      if (method === 'sendMessage' && String(body.text).includes('bbb')) return fail(429, 'Too Many Requests', { parameters: { retry_after: 1 } });
      return undefined;
    });
    const d = deps({ telegram, ask: async () => ({ id: 'e2', at: 1, role: 'tic', text: long }), sleep: async () => undefined });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('cut short')));
  });

  it('says so when the first piece of a reply cannot be sent at all, and never goes quiet', async () => {
    const telegram = servingBatches([[privateMessage(1, OWNER, 'hi')]], (method, body) => (
      method === 'sendMessage' && String(body.text).includes('Here you go') ? fail(400, 'Bad Request: can\'t parse entities') : undefined
    ));
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('could not send its reply')));
  });

  it('tries the first piece again on a server error, then says so when it still cannot be sent', async () => {
    const telegram = servingBatches([[privateMessage(1, OWNER, 'hi')]], (method, body) => (
      method === 'sendMessage' && String(body.text).includes('Here you go') ? fail(500, 'Internal Server Error') : undefined
    ));
    const sleeps: number[] = [];
    const d = deps({ telegram, sleep: async (ms) => { sleeps.push(ms); } });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('could not send its reply')));
    expect(telegram.of('sendMessage').filter((call) => String(call.body.text).includes('Here you go'))).toHaveLength(3);
    expect(sleeps).toEqual([2000, 4000]);
  });

  it('does not answer an update twice when Telegram delivers it again', async () => {
    const update = privateMessage(10, OWNER, 'remind me');
    const { d, telegram } = await runBatches([[update], [update]]);
    expect(d.asks).toHaveLength(1);
    expect(telegram.of('sendMessage')).toHaveLength(1);
  });

  it('says Tic restarted, and does not run it again, for a message it stopped in the middle of', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { ticFolder } = await import('../store');
    await mkdir(ticFolder(TIC), { recursive: true });
    await writeFile(join(ticFolder(TIC), 'telegram-seen.json'), JSON.stringify({ ids: [10] }));
    // The message was open when the last process ended: it is in the shared open list (openMessages.ts).
    await writeFile(join(ticFolder(TIC), 'open-messages.json'), JSON.stringify({ open: [{ key: 'tg:10', channel: 'telegram', target: String(OWNER), at: 1 }] }));
    const { d, telegram } = await runBatches([[privateMessage(10, OWNER, 'remind me')]]);
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('Tic restarted')));
    expect(d.asks).toHaveLength(0);
  });

  it('shows a job in the owner’s chat as one message that is edited to its result, with how to stop it', async () => {
    const { startJob, waitForJobs } = await import('../jobs');
    // The app gives each message its id, so an edit can be checked against the message it changes.
    const telegram = servingBatches([], (method) => (method === 'sendMessage' ? ok({ message_id: 900 }) : undefined));
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('getUpdates').length >= 1);
    await startJob(TIC, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'telegram', target: String(OWNER) },
      run: async (run) => {
        await run.progress('Reading sources.');
        return { state: 'done', summary: 'Office leases is ready.' };
      },
    });
    await waitForJobs(TIC);
    const shown = telegram.of('sendMessage').filter((call) => String(call.body.text).startsWith('Office leases:'));
    expect(shown).toHaveLength(1);
    expect(String(shown[0]!.body.text)).toContain('Say “stop Office leases” to stop it.');
    // The progress message ends as one short line, and the result is a new message the app notifies about.
    await until(() => telegram.of('editMessageText').some((call) => call.body.text === 'Done: Office leases.'));
    const finalEdit = telegram.of('editMessageText').find((call) => call.body.text === 'Done: Office leases.');
    expect(finalEdit!.body).toMatchObject({ chat_id: OWNER, message_id: 900 });
    await until(() => telegram.of('sendMessage').some((call) => call.body.text === 'Office leases is ready.'));
  });

  it('after a restart, reports a cut-off reply and a cut-off job to the owner, once each', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { ticFolder } = await import('../store');
    await mkdir(ticFolder(TIC), { recursive: true });
    // A message the owner sent before the restart, that Tic had not answered yet: written as the last process left it.
    await writeFile(join(ticFolder(TIC), 'open-messages.json'), JSON.stringify({ open: [{ key: 'tg:cut1', channel: 'telegram', target: String(OWNER), at: Date.now() - 60_000 }] }));
    const job = { id: 'job_tg_cut', name: 'Office leases', kind: 'research', state: 'lost', progress: 'Reading sources.', startedAt: 1, updatedAt: 2, trail: [], channel: { channel: 'telegram', target: String(OWNER) }, request: 'Office leases in Brisbane?', safe: true, pendingNotice: true };
    await writeFile(join(ticFolder(TIC), 'jobs.json'), JSON.stringify({ jobs: [job] }));
    const telegram = servingBatches([[]]);
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('Tic restarted while working on your last message')));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('Tic restarted while “Office leases”')));
    const sent = telegram.of('sendMessage').map((call) => String(call.body.text));
    expect(sent.filter((text) => text.includes('Tic restarted while working on your last message'))).toHaveLength(1);
    expect(sent.filter((text) => text.includes('Tic restarted while “Office leases”'))).toHaveLength(1);
  });

  it('after a restart, tells the owner once what a cut-off job had got to, with Continue, and Continue starts it again', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { ticFolder } = await import('../store');
    const { registerRestart, startJob } = await import('../jobs');
    await mkdir(ticFolder(TIC), { recursive: true });
    const job = { id: 'job_tg1', name: 'Office leases', kind: 'research', state: 'lost', progress: 'Reading sources.', startedAt: 1, updatedAt: 2, trail: [], channel: { channel: 'telegram', target: String(OWNER) }, request: 'Office leases in Brisbane?', safe: true, pendingNotice: true };
    await writeFile(join(ticFolder(TIC), 'jobs.json'), JSON.stringify({ jobs: [job] }));
    registerRestart('research', (ticId, restarted) => startJob(ticId, { name: restarted.name, kind: 'research', request: restarted.request, safe: true, channel: restarted.channel, run: async () => ({ state: 'done', summary: 'Office leases is ready.' }) }));
    const press = { update_id: 201, callback_query: { id: 'cbj', from: { id: OWNER }, data: 'jb:job_tg1', message: { chat: { id: OWNER, type: 'private' }, message_id: 5 } } };
    const telegram = servingBatches([[press]]);
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('Tic restarted while “Office leases”')));
    const notices = telegram.of('sendMessage').filter((call) => String(call.body.text).includes('Tic restarted while'));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.body.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Continue', callback_data: 'jb:job_tg1' }]] });
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('Started “Office leases” again')));
    expect(telegram.of('sendMessage').filter((call) => String(call.body.text).includes('Tic restarted while'))).toHaveLength(1);
  });

  it('puts a Stop button under a running job, and pressing it stops the job and ends its message', async () => {
    const { startJob, listJobs } = await import('../jobs');
    let pressed = false;
    const telegram = fakeTelegram((method, body, call) => {
      if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'tic_test_bot' });
      if (method === 'sendMessage') return ok({ message_id: 900 });
      if (method !== 'getUpdates') return ok({});
      // The owner presses the Stop button that the app shows on the job's message, and only that.
      const shown = telegram.of('sendMessage').find((call) => call.body.reply_markup)?.body.reply_markup as { inline_keyboard: Array<Array<{ callback_data: string }>> } | undefined;
      if (!shown || pressed) return ok([]);
      pressed = true;
      return ok([{ update_id: 301, callback_query: { id: 'cbs', from: { id: OWNER }, data: shown.inline_keyboard[0]![0]!.callback_data, message: { chat: { id: OWNER, type: 'private' }, message_id: 900 } } }]);
    });
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('getUpdates').length >= 1);
    const job = await startJob(TIC, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'telegram', target: String(OWNER) },
      run: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'Stopped.' }))),
    });
    await until(() => telegram.of('sendMessage').some((call) => call.body.reply_markup !== undefined));
    expect(telegram.of('sendMessage').find((call) => call.body.reply_markup)!.body.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Stop', callback_data: `js:${job.id}` }]] });
    for (let i = 0; i < 300 && (await listJobs(TIC)).find((item) => item.id === job.id)?.state !== 'stopped'; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await until(() => telegram.of('editMessageText').some((call) => call.body.text === 'Stopped: Office leases.'));
    expect(telegram.of('editMessageText').find((call) => call.body.text === 'Stopped: Office leases.')!.body.reply_markup).toEqual({ inline_keyboard: [] });
  });

  it('tells the owner when a message could not be handled, and moves on to the next', async () => {
    const { telegram } = await runBatches([[privateMessage(1, OWNER, 'hi')]], { ask: async () => { throw new Error('boom'); } });
    await until(() => telegram.of('sendMessage').some((call) => String(call.body.text).includes('could not be handled')));
  });
});

describe('Forget from Telegram can be undone', () => {
  it('offers Undo after Forget, and puts the fact back when the owner presses it', async () => {
    const { appendEntry, readState, updateState } = await import('../store');
    await updateState(TIC, (state) => { state.memory.push({ id: 'm_trains', text: 'You prefer trains', at: 1, origin: 'tic' }); });
    await appendEntry(TIC, { role: 'tic', text: 'Noted.', learned: [{ id: 'm_trains', text: 'You prefer trains', from: ['e1'] }] });
    const press = (id: string, data: string) => ({ update_id: id === 'f' ? 60 : 61, callback_query: { id, from: { id: OWNER }, data, message: { chat: { id: OWNER, type: 'private' }, message_id: 1 } } });
    const telegram = fakeTelegram((method, _body, call) => {
      if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'tic_test_bot' });
      if (method === 'getUpdates') {
        if (call === 1) return ok([press('f', 'lk:m_trains:f')]);
        // Telegram delivers the Undo press once the Undo button has been sent.
        const undo = telegram.of('sendMessage').flatMap((call) => call.body.reply_markup?.inline_keyboard?.[0] ?? []).find((button: { callback_data?: string }) => String(button.callback_data).startsWith('mu:'));
        if (call === 2 && undo) return ok([press('u', undo.callback_data)]);
        return call < 3 ? ok([]) : 'hang';
      }
      return ok({});
    });
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    stops.push(startTelegram(TIC, d));
    await until(() => telegram.of('answerCallbackQuery').some((call) => call.body.callback_query_id === 'u'));
    expect((await readState(TIC)).memory.map((item) => item.text)).toEqual(['You prefer trains']);
    expect(telegram.of('answerCallbackQuery').find((call) => call.body.callback_query_id === 'u')!.body.text).toBe('Put back');
  });
});

describe('sending a file to the owner', () => {
  it('sends a picture as a photo, and another file as a document, to the paired chat', async () => {
    const { checkTicFile } = await import('../files');
    const folder = await mkdtemp(path.join(os.tmpdir(), 'tic-tg-files-'));
    try {
      await writeFile(path.join(folder, 'fox.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
      await writeFile(path.join(folder, 'notes.txt'), 'hello');
      const telegram = fakeTelegram();
      const d = deps({ telegram });
      await d.keychain.set('tic-telegram-bot-token', TOKEN);
      await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
      const photo = await checkTicFile({ path: path.join(folder, 'fox.png'), mime: 'image/png', name: 'fox.png' }, folder);
      const doc = await checkTicFile({ path: path.join(folder, 'notes.txt'), mime: 'text/plain', name: 'notes.txt' }, folder);
      const { sendFileToOwner } = await import('../channels/telegram');
      expect(await sendFileToOwner(TIC, photo as Extract<typeof photo, { ok: true }>, d)).toBe(true);
      expect(await sendFileToOwner(TIC, doc as Extract<typeof doc, { ok: true }>, d)).toBe(true);
      expect(telegram.of('sendPhoto')[0]?.body.chat_id).toBe(String(OWNER));
      expect(telegram.of('sendPhoto')[0]?.body.photo).toMatch(/^file:/);
      expect(telegram.of('sendDocument')[0]?.body.document).toMatch(/^file:/);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe('stop and change of direction on Telegram', () => {
  it('answers a stop word at once while Tic is working, and does not wait behind the reply in progress', async () => {
    const telegram = servingBatches([[privateMessage(1, OWNER, 'Draft the note for Sam')], [privateMessage(2, OWNER, 'stop')]]);
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    // A message from the test before counts as the start of this run when it came within 50 ms of it, and the first message here
    // is then joined to it instead of noted (seen on Linux, 31 Dec 2026).
    await new Promise((resolve) => setTimeout(resolve, 60));
    const running = startTurn(TIC, 'mac');
    try {
      stops.push(startTelegram(TIC, d));
      await until(() => telegram.of('sendMessage').some((call) => /^Stopped\./.test(String(call.body.text))));
      // The reply to the first message comes from its own handler, so it can be sent after "Stopped." (Linux, 31 Dec 2026).
      await until(() => telegram.of('sendMessage').some((call) => call.body.text === 'Noted. I will take it in with what I am doing.'));
      expect(telegram.of('sendMessage').some((call) => call.body.text === 'Noted. I will take it in with what I am doing.')).toBe(true);
      expect(d.asks).toHaveLength(0);
    } finally {
      endTurn(TIC, running, 'stopped');
    }
  });
});

describe('pictures on Telegram', () => {
  const picture = { ok: true as const, file: { path: 'images/fox.png', mime: 'image/png', name: 'fox.png', size: 4 }, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), size: 4, mime: 'image/png' };

  it('a reply to a picture Tic sent reaches Tic with the picture named, and the words after it', async () => {
    const telegram = fakeTelegram((method) => (method === 'sendPhoto' ? ok({ message_id: 77 }) : ok({})));
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    expect(await sendFileToOwner(TIC, picture, d)).toBe(true);
    const { d: inbound } = await runBatches([[privateMessage(20, OWNER, 'make it darker', { reply_to_message: { message_id: 77 } })]]);
    expect((await readThread(TIC)).find((entry) => entry.role === 'note' && entry.shown === '')?.text).toContain('images/fox.png');
    expect(inbound.asks[0]!.text.trim()).toMatch(/^make it darker$/m);
    expect(inbound.asks[0]!.text).not.toContain('images/fox.png');
  });

  it('a message that is no reply arrives exactly as it was typed, also after a picture', async () => {
    const telegram = fakeTelegram((method) => (method === 'sendPhoto' ? ok({ message_id: 78 }) : ok({})));
    const d = deps({ telegram });
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    await d.keychain.set('tic-telegram-bot-token', TOKEN);
    await sendFileToOwner(TIC, picture, d);
    const { d: inbound } = await runBatches([[privateMessage(21, OWNER, 'again, but brighter')]]);
    expect(inbound.asks[0]!.text).not.toContain('images/fox.png');
  });
});
