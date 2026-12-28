import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTelegram, type TelegramDeps } from '../channels/telegram';
import { readSettings, saveSettings } from '../settings';
import type { Entry } from '../types';

const TIC = 'tic_test';
const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const OWNER = 4242;
const STRANGER = 9999;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(64, 7)]);
const NOT_READ_MEDIA = 'I can read text, photos, PDFs, text files and voice notes. Other kinds of message are not read yet.';

let stateDir: string;
let previousStateDir: string | undefined;
let stops: Array<() => void> = [];

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tgflow-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });

/** A fake Telegram: serves the given update batches, then waits. Keeps every request for the checks. */
function fakeBot(batches: unknown[][], file: { bytes: Buffer; filePath: string }) {
  const calls: Array<{ url: string; body: Record<string, any> }> = [];
  const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
    const address = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url: address, body });
    if (address.includes('/getMe')) return Promise.resolve(ok({ id: 1, is_bot: true, username: 'tic_test_bot' }));
    if (address.includes('/getUpdates')) {
      const n = calls.filter((c) => c.url.includes('/getUpdates')).length;
      if (n <= batches.length) return Promise.resolve(ok(batches[n - 1]));
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    if (address.includes('/getFile')) return Promise.resolve(ok({ file_id: body.file_id, file_path: file.filePath, file_size: file.bytes.length }));
    if (address.includes('/file/bot')) return Promise.resolve(new Response(new Uint8Array(file.bytes)));
    return Promise.resolve(ok({}));
  }) as unknown as typeof fetch;
  return { fetchFn, calls, of: (fragment: string) => calls.filter((c) => c.url.includes(fragment)) };
}

async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const update = (updateId: number, chatId: number, extra: Record<string, unknown>) => ({
  update_id: updateId,
  message: { message_id: updateId, from: { id: chatId, is_bot: false }, chat: { id: chatId, type: 'private' }, ...extra },
});

interface Run {
  asks: Array<{ text: string; facts: unknown }>;
  sent: string[];
  bot: ReturnType<typeof fakeBot>;
  transcribed: number;
}

/** Runs the poller over the batches. Waits until every batch has been read and handled. */
async function run(batches: unknown[][], opts: { transcribeThrows?: boolean; file?: { bytes: Buffer; filePath: string } } = {}): Promise<Run> {
  const bot = fakeBot(batches, opts.file ?? { bytes: PNG, filePath: 'photos/file_1.jpg' });
  const asks: Run['asks'] = [];
  const reply: Entry = { id: 'e1', at: 1, role: 'tic', text: 'Here you go.' };
  let transcribed = 0;
  const keychain = new Map<string, string>([['tic-telegram-bot-token', TOKEN]]);
  await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
  const deps: TelegramDeps = {
    fetch: bot.fetchFn,
    keychain: {
      get: async (account: string) => keychain.get(account) ?? null,
      set: async (account: string, value: string) => void keychain.set(account, value),
      remove: async (account: string) => void keychain.delete(account),
    },
    ask: async (_ticId, text, _via, facts) => {
      asks.push({ text, facts });
      return reply;
    },
    answer: async () => ({ ok: true }),
    now: () => Date.now(),
    sleep: async () => undefined,
    media: {
      describe: async () => 'a red bicycle',
      transcribe: async () => {
        transcribed += 1;
        if (opts.transcribeThrows) throw new Error('No speech service is set up.');
        return { text: 'book a table for two' };
      },
    },
  };
  stops.push(startTelegram(TIC, deps));
  await until(() => bot.of('/getUpdates').length >= batches.length + 1);
  const sent = bot.of('/sendMessage').map((c) => String(c.body.text ?? ''));
  return { asks, sent, bot, transcribed };
}

describe('media from the paired chat', () => {
  it('reads a photo the owner sends, with its caption, as outside information', async () => {
    const out = await run([[update(1, OWNER, {
      caption: 'what is this',
      photo: [{ file_id: 'p1', width: 800, height: 800, file_size: PNG.length }],
    })]]);
    await until(() => out.asks.length === 1);
    expect(out.asks[0]!.text).toContain('a red bicycle');
    expect(out.asks[0]!.text).toContain('what is this');
    expect(out.asks[0]!.facts).toEqual({ private: true, untrusted: true });
  });

  it('answers a voice note from the owner with its words as the message', async () => {
    const out = await run([[update(1, OWNER, { voice: { file_id: 'v1', file_size: OGG.length, mime_type: 'audio/ogg' } })]], {
      file: { bytes: OGG, filePath: 'voice/file_2.oga' },
    });
    await until(() => out.asks.length === 1);
    expect(out.asks[0]).toEqual({ text: 'book a table for two', facts: {} });
    expect(out.transcribed).toBe(1);
  });

  it('says so when speech to text is not set up, and asks nothing', async () => {
    const out = await run([[update(1, OWNER, { voice: { file_id: 'v1' } })]], {
      file: { bytes: OGG, filePath: 'voice/file_2.oga' },
      transcribeThrows: true,
    });
    await until(() => out.sent.length >= 1);
    expect(out.sent[0]).toContain('not set up');
    expect(out.asks).toHaveLength(0);
  });

  it('replies with what it can read for a kind of message it does not read', async () => {
    const out = await run([[update(1, OWNER, { sticker: { file_id: 's' } })]]);
    await until(() => out.sent.length >= 1);
    expect(out.sent[0]).toBe(NOT_READ_MEDIA);
    expect(out.asks).toHaveLength(0);
  });

  it('never sends the bot token in a message back to the chat', async () => {
    const out = await run([[update(1, OWNER, { voice: { file_id: 'v1' } })]], {
      file: { bytes: OGG, filePath: 'voice/file_2.oga' },
      transcribeThrows: true,
    });
    await until(() => out.sent.length >= 1);
    expect(JSON.stringify(out.bot.calls.filter((c) => c.url.includes('/sendMessage')).map((c) => c.body))).not.toContain(TOKEN);
  });

  it('ignores media from any other chat: no file is fetched and nothing is asked', async () => {
    const out = await run([[update(1, STRANGER, { photo: [{ file_id: 'p1', width: 1, height: 1 }] })]]);
    expect(out.asks).toHaveLength(0);
    expect(out.bot.of('/getFile')).toHaveLength(0);
    expect(out.bot.of('/sendMessage')).toHaveLength(0);
    expect((await readSettings(TIC)).telegram?.chatId).toBe(OWNER);
  });
});
