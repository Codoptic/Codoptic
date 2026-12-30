import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sendToOwner, startTelegram, TELEGRAM_ACCOUNT, type TelegramDeps } from '../channels/telegram';
import { saveSettings } from '../settings';
import { updateState } from '../store';
import type { Entry } from '../types';

const TIC = 'tic_format';
const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const OWNER = 4242;

let stateDir: string;
let previous: string | undefined;
let stops: Array<() => void> = [];

beforeEach(async () => {
  previous = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-telegram-format-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type Body = Record<string, any>;
const ok = () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
const fail = (code: number, description: string) => new Response(JSON.stringify({ ok: false, error_code: code, description }), { status: code });
const PARSE_ERROR = "Bad Request: can't parse entities: Unsupported start tag";

/** A fake Telegram that records every sendMessage. `answer` decides how each is met. */
function setup(answer: (body: Body, call: number) => Response = ok, over: Partial<TelegramDeps> = {}) {
  const sent: Body[] = [];
  const deps: Partial<TelegramDeps> = {
    fetch: (async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/sendMessage')) return ok();
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return answer(body, sent.length);
    }) as unknown as typeof fetch,
    keychain: { get: async (account) => (account === TELEGRAM_ACCOUNT ? TOKEN : null), set: async () => undefined, remove: async () => undefined },
    ...over,
  };
  return { sent, deps };
}

describe('what Tic sends on Telegram', () => {
  it('sends Markdown as entities, never as marks', async () => {
    const { sent, deps } = setup();
    expect(await sendToOwner(TIC, 'Morning brief\n\n**Two** things: `deploy` and [notes](https://x.test/n).', deps)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe('Morning brief\n\nTwo things: deploy and notes.');
    expect(sent[0]!.entities.map((entity: Body) => entity.type)).toEqual(['bold', 'code', 'text_link']);
    expect(sent[0]!).not.toHaveProperty('parse_mode');
    expect(sent[0]!.disable_web_page_preview).toBe(true);
  });

  it('sends plain words without an entities field', async () => {
    const { sent, deps } = setup();
    await sendToOwner(TIC, 'hello', deps);
    expect(sent[0]!).not.toHaveProperty('entities');
  });

  it('resends the same words as plain text when Telegram cannot parse the formatting', async () => {
    const { sent, deps } = setup((body) => (body.entities ? fail(400, PARSE_ERROR) : ok()));
    expect(await sendToOwner(TIC, '**Done.** See [the log](https://x.test/log).', deps)).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1]!).not.toHaveProperty('entities');
    expect(sent[1]!.text).toBe('Done. See the log (https://x.test/log).');
  });

  it('carries on with the later pieces after one fell back', async () => {
    const { sent, deps } = setup((body, call) => (call === 1 ? fail(400, PARSE_ERROR) : ok()));
    expect(await sendToOwner(TIC, `**start** ${'word '.repeat(1500)}**end**`, deps)).toBe(true);
    expect(sent).toHaveLength(3);
    expect(sent[1]!).not.toHaveProperty('entities');
    expect(sent[2]!.entities).toEqual([expect.objectContaining({ type: 'bold' })]);
  });

  it('does not send twice for other failures, and reports a plain send that fails too', async () => {
    // A slow-down is tried again as the same formatted words (never a plain copy), then the owner is told it did not arrive.
    const limited = setup(() => fail(429, 'Too Many Requests'), { sleep: async () => undefined });
    expect(await sendToOwner(TIC, '**x**', limited.deps)).toBe(false);
    expect(limited.sent).toHaveLength(4);
    expect(limited.sent.slice(0, 3).every((body) => body.entities?.length === 1)).toBe(true);
    expect(limited.sent[3]!.text).toBe('Tic could not send its reply. Ask again in a moment.');
    const refused = setup(() => fail(400, 'Bad Request: chat not found'));
    expect(await sendToOwner(TIC, '**x**', refused.deps)).toBe(false);
    expect(refused.sent).toHaveLength(3);
    const plain = setup(() => fail(400, 'Bad Request: chat not found'));
    expect(await sendToOwner(TIC, 'x', plain.deps)).toBe(false);
    expect(plain.sent).toHaveLength(2);
  });

  it('answers the owner with formatting, and shows what waits for a yes exactly, with the buttons last', async () => {
    const preview = `Run a command\nrm -rf **/*.log\n${'x'.repeat(4200)}`;
    const reply: Entry = { id: 'e', at: 1, role: 'tic', text: '## Plan\n\nI will *clean* the logs.' };
    let delivered = false;
    const { sent, deps } = setup(ok, {
      ask: async () => {
        await updateState(TIC, (state) => {
          state.approvals.push({ id: 'ap_1', tool: 'run', kind: 'change', input: {}, preview, digest: 'd', status: 'waiting', createdAt: Date.now() + 1 } as never);
        });
        return reply;
      },
      sleep: async () => undefined,
    });
    const inner = deps.fetch!;
    deps.fetch = (async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/getUpdates')) return inner(url, init);
      if (delivered) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      delivered = true;
      return new Response(JSON.stringify({ ok: true, result: [{ update_id: 1, message: { message_id: 1, chat: { id: OWNER, type: 'private' }, text: 'clean up' } }] }));
    }) as unknown as typeof fetch;
    stops.push(startTelegram(TIC, deps));
    const started = Date.now();
    while (sent.length < 3) {
      if (Date.now() - started > 3000) throw new Error('timed out');
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(sent[0]!.text).toBe('Plan\n\nI will clean the logs.');
    expect(sent[0]!.entities.map((entity: Body) => entity.type)).toEqual(['bold', 'italic']);
    const approval = sent.slice(1);
    expect(approval.map((body) => body.text).join('').replace(/\n/g, '')).toBe(`Waiting for your yes:${preview}`.replace(/\n/g, ''));
    for (const body of approval) expect(body.entities.map((entity: Body) => entity.type)).toEqual(['pre']);
    expect(approval.at(-1)).toHaveProperty('reply_markup');
    expect(approval[0]).not.toHaveProperty('reply_markup');
  });
});
