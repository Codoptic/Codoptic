// @vitest-environment node
/**
 * A tidy-up from start to finish through WhatsApp: the owner's messages come in through a fake linked device, and the plan and the
 * results go back through it. The model step is stood in for by the test: "Tidy up Downloads" calls tidy_apply, "Put it back" calls
 * tidy_undo, and other "Tidy up" words plan. WhatsApp has no buttons for choices, so the options go out as lines to type back.
 * Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startWhatsApp, whatsappStatus, type WhatsAppDeps, type WhatsAppSocket } from '../channels/whatsapp';
import { saveCredentials } from '../channels/whatsappAuth';
import { settleOpen } from '../openMessages';
import { tidyTools } from '../tidy/tools';
import type { Entry } from '../types';

const OWN = '61400000000@s.whatsapp.net';
const OWN_DEVICE = '61400000000:3@s.whatsapp.net';
const OWN_LID = '999@lid';
const TIC = 'tic_tidy_whatsapp';
const past = new Date('2026-01-01T00:00:00Z');

let stateDir: string;
let home: string;
let downloads: string;
let stops: Array<() => void> = [];
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-wa-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-wa-home-'));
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

/** A fake linked device: the library's events and sends, with nothing on the network. */
class FakeSocket implements WhatsAppSocket {
  handlers = new Map<string, Array<(data: unknown) => void>>();
  user: { id?: string; lid?: string } = { id: OWN_DEVICE, lid: OWN_LID };
  sent: Array<{ jid: string; content: Record<string, unknown> }> = [];
  ev = {
    on: (name: string, listener: (data: unknown) => void) => {
      this.handlers.set(name, [...(this.handlers.get(name) ?? []), listener]);
    },
  };
  async sendMessage(jid: string, content: Record<string, unknown>): Promise<unknown> {
    this.sent.push({ jid, content });
    return { key: { id: `out_${this.sent.length}` } };
  }
  async logout(): Promise<void> {}
  end(): void {}
  emit(name: string, data: unknown): void {
    for (const listener of this.handlers.get(name) ?? []) listener(data);
  }
  texts(): string[] {
    return this.sent.map((item) => String(item.content.text ?? ''));
  }
}

async function until(check: () => boolean | Promise<boolean>, ms = 6000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The folder as each turn left it, in order, so the checks do not race the next message. */
const folderAfterTurn: string[][] = [];

/** Turns run one after another, as the Tic service runs them. */
let turns: Promise<unknown> = Promise.resolve();

/** Stands in for the model step: picks the tidy tool for the owner's words, and writes the choices out as lines to type back. */
function ticStandIn(ticId: string, text: string): Promise<Entry> {
  const next = turns.then(() => answerOne(ticId, text));
  turns = next.catch(() => undefined);
  return next;
}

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

const text = (id: string, body: string) => ({ key: { remoteJid: OWN, fromMe: true, id }, message: { conversation: body } });

describe('a tidy-up through WhatsApp', () => {
  it('shows the plan readably with the choice as a line to type, applies it once, and puts it back', async () => {
    await saveCredentials(path.join(stateDir, 'whatsapp'), { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
    const sockets: FakeSocket[] = [];
    const deps: WhatsAppDeps = {
      now: () => Date.now(),
      sleep: async () => undefined,
      ask: ticStandIn,
      answer: async () => ({ ok: true }),
      authDir: () => path.join(stateDir, 'whatsapp'),
      freshCredentials: async () => ({ registered: false, marker: 'fresh' }),
      open: async () => {
        const sock = new FakeSocket();
        sockets.push(sock);
        return sock;
      },
      download: async () => Buffer.from('file-bytes'),
      qrImage: async (value) => `data:image/png;base64,QR-${value}`,
      pieces: async (markdown) => [{ kind: 'text', source: markdown }],
      media: { transcribe: async () => ({ text: 'heard this' }) },
    };
    stops.push(startWhatsApp(TIC, deps));
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await until(async () => (await whatsappStatus(TIC, deps)).state === 'running');

    const sock = sockets[0]!;
    const inbound = (id: string, body: string) => sock.emit('messages.upsert', { messages: [text(id, body)], type: 'notify' });
    inbound('m1', 'Tidy up my Downloads');
    await until(() => sock.texts().length >= 1 && folderAfterTurn.length >= 1);
    inbound('m2', 'Tidy up Downloads');
    await until(() => sock.texts().length >= 2 && folderAfterTurn.length >= 2);
    inbound('m3', 'Tidy up Downloads');
    await until(() => sock.texts().length >= 3 && folderAfterTurn.length >= 3);
    inbound('m4', 'Put it back');
    await until(() => sock.texts().length >= 4 && folderAfterTurn.length >= 4);

    const [plan, applied, again, restored] = sock.texts() as [string, string, string, string];
    const [beforeApply, afterApply, afterAgain, afterUndo] = folderAfterTurn as [string[], string[], string[], string[]];

    // The plan reads as words, with the choice written out to type back.
    expect(plan).toMatch(/Plan for Downloads: 2 to move\./);
    expect(plan).toMatch(/Nothing is deleted or overwritten\. Undo works for 30 days\./);
    expect(plan).toMatch(/- Tidy up Downloads\n- Change something$/);
    expect(plan).not.toMatch(/\*\*|Plan [0-9a-f]{8}|tidy_/);
    expect(beforeApply).toContain('Invoice 1.pdf');

    // The Tidy up words move the files once, and the card says what moved and how to put it back.
    expect(applied).toMatch(/Tidied 2 files in Downloads\./);
    expect(applied).toMatch(/Put it back/);
    expect(afterApply).not.toContain('Invoice 1.pdf');

    // A second Tidy up does nothing, and says so.
    expect(again).toMatch(/already done, so nothing was moved/);
    expect(afterAgain).toEqual(afterApply);

    // Put it back restores the files to where they were.
    expect(restored).toMatch(/Put back 2 files/);
    expect(afterUndo).toEqual(expect.arrayContaining(['Invoice 1.pdf', 'setup.dmg']));
    expect((await whatsappStatus(TIC, deps)).state).toBe('running');
  });
});
