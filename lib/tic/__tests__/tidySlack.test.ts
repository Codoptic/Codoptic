// @vitest-environment node
/**
 * A tidy-up from start to finish through Slack: the owner's direct message comes in over a fake Socket Mode connection, and the
 * plan and the results are posted back through a fake Web API. The model step is stood in for by the test: "Tidy up Downloads"
 * calls tidy_apply, "Put it back" calls tidy_undo, and other "Tidy up" words plan. The options are written out as lines to type
 * back, as the Tic service does for channels without buttons. Made-up files in temporary folders only.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSlack, type SlackDeps, type SocketLike } from '../channels/slack';
import { settleOpen } from '../openMessages';
import { saveSettings } from '../settings';
import { tidyTools } from '../tidy/tools';
import type { Entry } from '../types';

const TIC = 'tic_tidy_slack';
const BOT = 'xoxb-fake-bot-token-for-tests-only';
const APP = 'xapp-fake-app-token-for-tests-only';
const OWNER = 'UOWNER';
const TEAM = 'T1';
const DM = 'D_OWNER';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const past = new Date('2026-01-01T00:00:00Z');

let stateDir: string;
let home: string;
let downloads: string;
let previousStateDir: string | undefined;
let stops: Array<() => void> = [];
let server: FakeSlack;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-slack-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-slack-home-'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  for (const name of ['Invoice 1.pdf', 'setup.dmg']) {
    await writeFile(path.join(downloads, name), `bytes of ${name}`);
    await utimes(path.join(downloads, name), past, past);
  }
  server = new FakeSlack();
  await server.listen();
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  await settleOpen();
  await server.close();
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A fake Slack: the Web API over HTTP and Socket Mode over a real WebSocket on this machine. Only what a DM needs. */
class FakeSlack {
  url = '';
  acks: string[] = [];
  messages: Array<{ channel: string; ts: string; text: string }> = [];
  private http: Server;
  private socket: Duplex | null = null;
  private clock = 1000;

  constructor() {
    this.http = createServer((req, res) => void this.api(req, res));
    this.http.on('upgrade', (req, socket) => this.upgrade(req, socket));
  }

  listen(): Promise<void> {
    return new Promise((resolve) => this.http.listen(0, '127.0.0.1', () => {
      const { port } = this.http.address() as { port: number };
      this.url = `http://127.0.0.1:${port}`;
      resolve();
    }));
  }

  close(): Promise<void> {
    this.socket?.destroy();
    return new Promise((resolve) => this.http.close(() => resolve()));
  }

  get connected(): boolean {
    return this.socket !== null;
  }

  /** Sends one Socket Mode frame to the connected client. */
  send(frame: Record<string, unknown>): void {
    if (!this.socket) throw new Error('not connected');
    const payload = Buffer.from(JSON.stringify(frame));
    const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
    this.socket.write(Buffer.concat([header, payload]));
  }

  /**
   * The words Tic posted in the owner's direct message, in order, as Slack now holds them. Tic posts a placeholder first and then
   * updates it with the reply ("Working on it…", or "Still working on it…" when slow), so those are left out here.
   */
  dmTexts(): string[] {
    return this.messages.filter((item) => item.channel === DM && !/^(Working on it…|Still working on it…)/.test(item.text)).map((item) => item.text);
  }

  private async api(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const method = (req.url ?? '').replace(/^\/api\//, '');
    const body = raw ? JSON.parse(raw) : {};
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    const reply = (data: Record<string, unknown>) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (method === 'auth.test') {
      if (token !== BOT) return reply({ ok: false, error: 'invalid_auth' });
      return reply({ ok: true, user: 'tic', user_id: 'UBOT', team: 'Test Workspace', team_id: TEAM });
    }
    if (method === 'apps.connections.open') {
      if (token !== APP) return reply({ ok: false, error: 'invalid_auth' });
      return reply({ ok: true, url: `ws://127.0.0.1:${new URL(this.url).port}/socket` });
    }
    if (token !== BOT) return reply({ ok: false, error: 'invalid_auth' });
    if (method === 'conversations.open') return reply({ ok: true, channel: { id: DM } });
    if (method === 'chat.postMessage') {
      const ts = `${this.clock++}.000100`;
      this.messages.push({ channel: body.channel, ts, text: body.text });
      return reply({ ok: true, channel: body.channel, ts });
    }
    if (method === 'chat.update') {
      const found = this.messages.find((item) => item.ts === body.ts && item.channel === body.channel);
      if (!found) return reply({ ok: false, error: 'message_not_found' });
      found.text = body.text;
      return reply({ ok: true, channel: body.channel, ts: body.ts });
    }
    return reply({ ok: false, error: 'unknown_method' });
  }

  private upgrade(req: IncomingMessage, socket: Duplex): void {
    if (req.url !== '/socket') {
      socket.destroy();
      return;
    }
    const key = String(req.headers['sec-websocket-key']);
    const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    this.socket = socket;
    socket.on('error', () => undefined);
    socket.on('close', () => { if (this.socket === socket) this.socket = null; });
    socket.on('data', (chunk: Buffer) => {
      const json = readText(chunk);
      if (json?.envelope_id) this.acks.push(json.envelope_id);
    });
    this.send({ type: 'hello', num_connections: 1 });
  }
}

/** Reads one masked client text frame, enough for the envelope acknowledgements. */
function readText(buf: Buffer): { envelope_id?: string } | null {
  if (buf.length < 2 || (buf[0]! & 0x0f) !== 0x1) return null;
  let length = buf[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    length = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = buf.subarray(offset, offset + 4);
  const data = Buffer.from(buf.subarray(offset + 4, offset + 4 + length));
  for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i % 4]!;
  try {
    return JSON.parse(data.toString('utf8')) as { envelope_id?: string };
  } catch {
    return null;
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 15));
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
    ? await pick('tidy_apply').run({ folder: 'Downloads' }, { ticId: TIC, via: 'slack' })
    : /^put it back$/i.test(words)
      ? await pick('tidy_undo').run({}, { ticId: TIC, via: 'slack' })
      : await pick('tidy_plan').run({ folder: 'Downloads' }, { ticId: TIC, via: 'slack' });
  folderAfterTurn.push((await readdir(downloads)).sort());
  const options = outcome.choices?.options ?? [];
  const lines = options.length ? `\n\n${options.map((option) => `- ${option}`).join('\n')}` : '';
  return { id: `e_${Date.now()}`, at: Date.now(), role: 'tic', text: `${outcome.text}${lines}` };
}

function keychain() {
  const values = new Map<string, string>([
    ['tic-slack-bot-token', BOT],
    ['tic-slack-app-token', APP],
  ]);
  return {
    get: async (account: string) => values.get(account) ?? null,
    set: async (account: string, value: string) => void values.set(account, value),
    remove: async (account: string) => void values.delete(account),
  };
}

/** Points Slack's own addresses at the fake server. Nothing else is rewritten. */
function fetchToFake(): typeof fetch {
  return ((url: string | URL | Request, init?: RequestInit) => {
    const address = String(url).replace('https://slack.com/api/', `${server.url}/api/`);
    return fetch(address, init);
  }) as typeof fetch;
}

let eventSeq = 0;
function dm(text: string) {
  eventSeq++;
  return {
    type: 'events_api',
    envelope_id: `env_${eventSeq}`,
    payload: {
      team_id: TEAM,
      event_id: `Ev${eventSeq}`,
      event: { type: 'message', channel: DM, channel_type: 'im', user: OWNER, text, ts: `${eventSeq}.0001` },
    },
  };
}

describe('a tidy-up through Slack', () => {
  it('shows the plan readably with the choice as a line to type, applies it once, and puts it back', async () => {
    await saveSettings(TIC, { slack: { on: true, userId: OWNER, teamId: TEAM, dmChannel: DM, botUserId: 'UBOT' } });
    const deps: SlackDeps = {
      fetch: fetchToFake(),
      keychain: keychain(),
      ask: ticStandIn,
      answer: async () => ({ ok: true }),
      now: () => Date.now(),
      sleep: async (ms: number) => {
        await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
      },
      socket: (url: string) => new WebSocket(url) as unknown as SocketLike,
    };
    stops.push(startSlack(TIC, deps));
    await until(() => server.connected);

    const sendAndWait = async (text: string, count: number) => {
      server.send(dm(text));
      await until(() => server.dmTexts().length >= count && folderAfterTurn.length >= count);
    };
    await sendAndWait('Tidy up my Downloads', 1);
    const [plan] = server.dmTexts() as [string];
    const [beforeApply] = folderAfterTurn as [string[]];

    // The plan reads as words, with the choice written out to type back.
    expect(plan).toMatch(/Plan for Downloads: 2 to move\./);
    expect(plan).toMatch(/Nothing is deleted or overwritten\. Undo works for 30 days\./);
    // Slack shows each option as a bullet line the person can type back.
    expect(plan).toMatch(/\n• Tidy up Downloads\n• Change something$/);
    expect(plan).not.toMatch(/\*\*|Plan [0-9a-f]{8}|tidy_/);
    expect(beforeApply).toContain('Invoice 1.pdf');

    await sendAndWait('Tidy up Downloads', 2);
    const applied = server.dmTexts()[1]!;
    expect(applied).toMatch(/Tidied 2 files in Downloads\./);
    expect(applied).toMatch(/Put it back/);
    expect(folderAfterTurn[1]).not.toContain('Invoice 1.pdf');

    await sendAndWait('Tidy up Downloads', 3);
    expect(server.dmTexts()[2]).toMatch(/already done, so nothing was moved/);
    expect(folderAfterTurn[2]).toEqual(folderAfterTurn[1]);

    await sendAndWait('Put it back', 4);
    expect(server.dmTexts()[3]).toMatch(/Put back 2 files/);
    expect(folderAfterTurn[3]).toEqual(expect.arrayContaining(['Invoice 1.pdf', 'setup.dmg']));
    expect(server.acks.length).toBeGreaterThanOrEqual(4);
  });
});
