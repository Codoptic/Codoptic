/**
 * A tidy-up from start to finish through Telegram: the owner's messages come in through the fake Telegram API, the plan and the
 * results go out through it, and each answer is what the Tic tidy tools return. The step where the model picks a tool is stood
 * in for by the test: "Tidy up Downloads" calls tidy_apply, "Put it back" calls tidy_undo, and other "Tidy up" words plan.
 * Telegram has no buttons for choices, so the options go out as lines to type back. Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, rm, utimes, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { settleOpen } from '../openMessages';
import { startTelegram, type TelegramDeps } from '../channels/telegram';
import { saveSettings } from '../settings';
import { tidyTools } from '../tidy/tools';
import type { Entry } from '../types';

const TIC = 'tic_tidy_telegram';
const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const OWNER = 4242;
const past = new Date('2026-01-01T00:00:00Z');

let stateDir: string;
let home: string;
let downloads: string;
let stops: Array<() => void> = [];
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-tg-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-tg-home-'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  for (const name of ['Invoice 1.pdf', 'setup.dmg']) {
    await writeFile(path.join(downloads, name), `bytes of ${name}`);
    await utimes(path.join(downloads, name), past, past);
  }
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  await settleOpen();
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Call { method: string; body: Record<string, any> }
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });

/** A fake Telegram API that serves the batches of owner messages in turn, then waits. */
function fakeTelegram(batches: unknown[][]) {
  const calls: Call[] = [];
  let polls = 0;
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split('/').pop() ?? '';
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ method, body });
    if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'tic_test_bot' });
    if (method === 'getUpdates') {
      polls += 1;
      if (polls <= batches.length) return ok(batches[polls - 1]);
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return ok({});
  }) as unknown as typeof fetch;
  return { fetchFn, calls, of: (method: string) => calls.filter((call) => call.method === method) };
}

const message = (updateId: number, text: string) => ({
  update_id: updateId,
  message: { message_id: updateId, from: { id: OWNER, is_bot: false }, chat: { id: OWNER, type: 'private' }, text },
});

function fakeKeychain() {
  const values = new Map<string, string>();
  return {
    get: async (account: string) => values.get(account) ?? null,
    set: async (account: string, value: string) => void values.set(account, value),
    remove: async (account: string) => void values.delete(account),
  };
}

async function until(condition: () => boolean, ms = 4000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * Stands in for the model step: picks the tidy tool for the owner's words, and writes the choices out as lines to type back,
 * the same way the Tic service does for channels without buttons.
 */
let turns: Promise<unknown> = Promise.resolve();
function ticStandIn(ticId: string, text: string): Promise<Entry> {
  // Turns run one after another, as the Tic service runs them, so a second message waits for the first reply.
  const next = turns.then(() => answerOne(ticId, text));
  turns = next.catch(() => undefined);
  return next;
}

/** The folder as each turn left it, in order, so the checks do not race the next message. */
const folderAfterTurn: string[][] = [];

async function answerOne(_ticId: string, text: string): Promise<Entry> {
  const tools = tidyTools({ home });
  const pick = (name: string) => tools.find((tool) => tool.spec.name === name)!;
  const words = text.trim();
  const outcome = /^tidy up downloads$/i.test(words)
    ? await pick('tidy_apply').run({ folder: 'Downloads' }, { ticId: TIC, via: 'phone' })
    : /^put it back$/i.test(words)
      ? await pick('tidy_undo').run({}, { ticId: TIC, via: 'phone' })
      : await pick('tidy_plan').run({ folder: 'Downloads' }, { ticId: TIC, via: 'phone' });
  folderAfterTurn.push((await readdir(downloads)).sort());
  const options = outcome.choices?.options ?? [];
  const lines = options.length ? `\n\n${options.map((option) => `- ${option}`).join('\n')}` : '';
  return { id: `e_${Date.now()}`, at: Date.now(), role: 'tic', text: `${outcome.text}${lines}` };
}

describe('a tidy-up through Telegram', () => {
  it('shows the plan readably with the choice as a line to type, applies it once, and puts it back', async () => {
    const telegram = fakeTelegram([
      [message(1, 'Tidy up my Downloads')],
      [message(2, 'Tidy up Downloads')],
      [message(3, 'Tidy up Downloads')],
      [message(4, 'Put it back')],
    ]);
    await saveSettings(TIC, { telegram: { on: true, chatId: OWNER } });
    const keychain = fakeKeychain();
    await keychain.set('tic-telegram-bot-token', TOKEN);
    const deps: TelegramDeps = { fetch: telegram.fetchFn, keychain, ask: ticStandIn, answer: async () => ({ ok: true }), now: () => Date.now(), sleep: async () => undefined };
    stops.push(startTelegram(TIC, deps));

    const sentTexts = () => telegram.of('sendMessage').map((call) => String(call.body.text));
    await until(() => sentTexts().length >= 4 && folderAfterTurn.length >= 4);
    const sent = sentTexts();
    const [plan, applied, again, restored] = sent as [string, string, string, string];
    const [beforeApply, afterApply, afterAgain, afterUndo] = folderAfterTurn as [string[], string[], string[], string[]];

    // The plan reads as words: no markdown marks, no plan number, and the choice is written out to type back.
    expect(plan).toMatch(/Nothing is deleted or overwritten\. Undo works for 30 days\./);
    // Telegram shows each option as a bullet line the person can type back.
    expect(plan).toMatch(/\n• Tidy up Downloads\n• Change something$/);
    expect(plan).not.toMatch(/\*\*|Plan [0-9a-f]{8}|tidy_/);
    expect(beforeApply).toContain('Invoice 1.pdf');

    // The Tidy up words move the files once, and the card says what moved.
    expect(applied).toMatch(/Tidied 2 files in Downloads\./);
    expect(applied).toMatch(/Put it back/);
    expect(afterApply).not.toContain('Invoice 1.pdf');

    // A second Tidy up does nothing, and says so.
    expect(again).toMatch(/already done, so nothing was moved/);
    expect(afterAgain).toEqual(afterApply);

    // Put it back restores the files to where they were.
    expect(restored).toMatch(/Put back 2 files/);
    expect(afterUndo).toEqual(expect.arrayContaining(['Invoice 1.pdf', 'setup.dmg']));
  });
});
