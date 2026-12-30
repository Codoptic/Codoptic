// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codeIn, saveSlackTokens, sendFileToOwnerSlack, sendSlackToOwner, slackStatus, startSlack, startSlackPairing, testSlack, type SlackDeps, type SocketLike,
} from '../channels/slack';
import { settleOpen } from '../openMessages';
import { endTurn, startTurn } from '../live';
import { readSettings, saveSettings } from '../settings';
import { readThread, updateState } from '../store';
import type { Approval, Entry } from '../types';

const TIC = 'tic_test';
const BOT = 'xoxb-fake-bot-token-for-tests-only';
const APP = 'xapp-fake-app-token-for-tests-only';
const OWNER = 'UOWNER';
const OTHER = 'UOTHER';
const TEAM = 'T1';
const DM = 'D_OWNER';
const CHANNEL = 'C_SHARED';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

let stateDir: string;
let previousStateDir: string | undefined;
let stops: Array<() => void> = [];
let server: FakeSlack;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-slack-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  server = await startFakeSlack();
});

afterEach(async () => {
  stops.forEach((stop) => stop());
  stops = [];
  // Replies still being made write their last lines before the folder is taken away.
  await settleOpen();
  await server.close();
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/* ---------- A fake Slack: the Web API over HTTP and Socket Mode over a real WebSocket on this machine. ---------- */

interface Call { method: string; body: Record<string, any>; auth: string | undefined }

class FakeSlack {
  url = '';
  calls: Call[] = [];
  acks: string[] = [];
  connections = 0;
  /** Makes the next call to a method fail with this many 429s. */
  rateLimits = new Map<string, number>();
  /** A message whose text holds one of these words is refused with the error given, every time. */
  refuseText = new Map<string, string>();
  /** When set, any post or update that carries blocks is refused with this error, whatever its words. */
  refuseBlocks: string | null = null;
  messages: Array<{ channel: string; ts: string; text: string; thread_ts?: string; blocks?: unknown[] }> = [];
  /** Sent the moment the next socket opens, right behind the hello. */
  atOnce: Array<Record<string, unknown>> = [];
  private http!: Server;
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

  ofMethod(method: string): Call[] {
    return this.calls.filter((call) => call.method === method);
  }

  /** Sends one Socket Mode frame to the connected client. */
  send(frame: Record<string, unknown>): void {
    if (!this.socket) throw new Error('not connected');
    const payload = Buffer.from(JSON.stringify(frame));
    const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
    this.socket.write(Buffer.concat([header, payload]));
  }

  /** Drops the socket, as Slack does on a refresh or a sleeping Mac. */
  dropSocket(): void {
    this.socket?.destroy();
    this.socket = null;
  }

  get connected(): boolean {
    return this.socket !== null;
  }

  /** Pictures sent with the upload flow: the raw bytes, by upload address. */
  uploads: Array<{ id: string; bytes: Buffer }> = [];
  /** When set, the next upload address answers with this HTTP status instead of accepting the bytes. */
  uploadStatus = 200;
  /** Where each uploaded file was posted: the channel and the message ts. */
  shares = new Map<string, { channel: string; ts: string }>();

  private async api(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if ((req.url ?? '').startsWith('/upload/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      this.uploads.push({ id: (req.url ?? '').slice('/upload/'.length), bytes: Buffer.concat(chunks) });
      res.writeHead(this.uploadStatus);
      res.end('OK');
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const method = (req.url ?? '').replace(/^\/api\//, '');
    const body = raw ? JSON.parse(raw) : {};
    const auth = req.headers.authorization;
    this.calls.push({ method, body, auth });
    const pending = this.rateLimits.get(method) ?? 0;
    if (pending > 0) {
      this.rateLimits.set(method, pending - 1);
      res.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' });
      res.end('{"ok":false,"error":"ratelimited"}');
      return;
    }
    const reply = (data: Record<string, unknown>) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const token = auth?.replace(/^Bearer /, '');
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
    if (method === 'files.getUploadURLExternal') {
      const id = `F${this.uploads.length + 1}${this.calls.length}`;
      return reply({ ok: true, upload_url: `${this.url}/upload/${id}`, file_id: id });
    }
    if (method === 'files.completeUploadExternal') {
      // Slack posts the file into the channel as a message: its shares say which channel and message ts it is in.
      for (const item of body.files ?? []) this.shares.set(item.id, { channel: body.channel_id, ts: `${this.clock++}.000200` });
      return reply({ ok: true, files: body.files });
    }
    if (method === 'files.info') {
      const share = this.shares.get(body.file);
      return reply({ ok: true, file: { id: body.file, shares: share ? { public: { [share.channel]: [{ ts: share.ts }] } } : {} } });
    }
    if (method === 'chat.delete') {
      this.messages = this.messages.filter((item) => !(item.ts === body.ts && item.channel === body.channel));
      return reply({ ok: true, channel: body.channel, ts: body.ts });
    }
    if (method === 'chat.postMessage') {
      const refused = [...this.refuseText].find(([words]) => String(body.text).includes(words));
      if (refused) return reply({ ok: false, error: refused[1] });
      if (this.refuseBlocks && body.blocks) return reply({ ok: false, error: this.refuseBlocks });
      const ts = `${this.clock++}.000100`;
      this.messages.push({ channel: body.channel, ts, text: body.text, thread_ts: body.thread_ts, blocks: body.blocks });
      return reply({ ok: true, channel: body.channel, ts });
    }
    if (method === 'chat.update') {
      const found = this.messages.find((item) => item.ts === body.ts && item.channel === body.channel);
      if (!found) return reply({ ok: false, error: 'message_not_found' });
      if (this.refuseBlocks && body.blocks) return reply({ ok: false, error: this.refuseBlocks });
      found.text = body.text;
      if (body.blocks) found.blocks = body.blocks;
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
    this.connections++;
    let buffered = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('close', () => { if (this.socket === socket) this.socket = null; });
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        const frame = readClientFrame(buffered);
        if (!frame) break;
        buffered = buffered.subarray(frame.size);
        if (frame.opcode === 0x8) { socket.end(); return; }
        if (frame.opcode !== 0x1) continue;
        const json = JSON.parse(frame.text) as { envelope_id?: string };
        if (json.envelope_id) this.acks.push(json.envelope_id);
      }
    });
    this.send({ type: 'hello', num_connections: 1 });
    for (const frame of this.atOnce.splice(0)) this.send(frame);
  }
}

/** Reads one masked client frame (text or close) from the buffer, or null when it is not complete. */
function readClientFrame(buf: Buffer): { size: number; opcode: number; text: string } | null {
  if (buf.length < 2) return null;
  const opcode = buf[0]! & 0x0f;
  const masked = (buf[1]! & 0x80) !== 0;
  let length = buf[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buf.length < 4) return null;
    length = buf.readUInt16BE(2);
    offset = 4;
  }
  const maskBytes = masked ? 4 : 0;
  if (buf.length < offset + maskBytes + length) return null;
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  const data = Buffer.from(buf.subarray(offset + maskBytes, offset + maskBytes + length));
  if (mask) for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i % 4]!;
  return { size: offset + maskBytes + length, opcode, text: data.toString('utf8') };
}

async function startFakeSlack(): Promise<FakeSlack> {
  const fake = new FakeSlack();
  await fake.listen();
  return fake;
}

/* ---------- Deps: the fake server answers, the clock and the waits are quick, and the keychain is a Map. ---------- */

function keychain() {
  const values = new Map<string, string>();
  return {
    values,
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

function makeDeps(over: Partial<SlackDeps> = {}) {
  const kc = keychain();
  kc.values.set('tic-slack-bot-token', BOT);
  kc.values.set('tic-slack-app-token', APP);
  const waits: number[] = [];
  const asked: Array<{ text: string; via: string; facts: unknown }> = [];
  const answers: Array<[string, string, boolean, string]> = [];
  const replyFor = { current: { id: 'e1', at: 1, role: 'tic', text: 'Here you go.' } as Entry | null };
  const deps: SlackDeps = {
    fetch: fetchToFake(),
    keychain: kc,
    ask: vi.fn(async (_ticId: string, text: string, via: string, facts: unknown) => {
      asked.push({ text, via, facts });
      return replyFor.current;
    }) as unknown as SlackDeps['ask'],
    answer: vi.fn(async (_ticId: string, approvalId: string, yes: boolean, _remember: boolean, via: string) => {
      answers.push([_ticId, approvalId, yes, via]);
      return { ok: true };
    }) as unknown as SlackDeps['answer'],
    now: () => Date.now(),
    sleep: async (ms: number, signal?: AbortSignal) => {
      waits.push(ms);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(ms, 5));
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    },
    socket: (url: string) => new WebSocket(url) as unknown as SocketLike,
    ...over,
  };
  return { deps, kc, waits, asked, answers, replyFor };
}

/** Starts Tic's Slack connection with the deps, and remembers how to stop it. */
function connect(deps: SlackDeps): void {
  stops.push(startSlack(TIC, deps));
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function pairOwner(): Promise<void> {
  await saveSettings(TIC, { slack: { on: true, userId: OWNER, teamId: TEAM, dmChannel: DM, botUserId: 'UBOT' } });
}

let eventSeq = 0;
function messageEvent(over: Record<string, unknown> = {}) {
  eventSeq++;
  return {
    type: 'events_api',
    envelope_id: `env_${eventSeq}`,
    payload: {
      team_id: TEAM,
      event_id: `Ev${eventSeq}`,
      event: { type: 'message', channel: DM, channel_type: 'im', user: OWNER, text: 'hello', ts: `${eventSeq}.0001`, ...over },
    },
  };
}

function mentionEvent(over: Record<string, unknown> = {}) {
  eventSeq++;
  return {
    type: 'events_api',
    envelope_id: `env_${eventSeq}`,
    payload: {
      team_id: TEAM,
      event_id: `Ev${eventSeq}`,
      event: { type: 'app_mention', channel: CHANNEL, channel_type: 'channel', user: OWNER, text: '<@UBOT> what is up', ts: `${eventSeq}.0002`, ...over },
    },
  };
}

const posted = (channel: string) => server.messages.filter((item) => item.channel === channel);

/* ---------- Tests ---------- */

describe('Slack tokens', () => {
  it('refuses a token of the wrong shape before calling Slack, and never echoes it', async () => {
    const { deps } = makeDeps();
    await expect(saveSlackTokens({ bot: 'not-a-token-123456', app: APP }, deps)).rejects.toThrow(/xoxb-/);
    expect(server.calls).toHaveLength(0);
  });

  it('checks both tokens with Slack, stores them in the Keychain, and says nothing secret', async () => {
    const { deps, kc } = makeDeps({ keychain: keychain() });
    const bot = await saveSlackTokens({ bot: BOT, app: APP }, deps);
    expect(bot).toEqual({ botName: 'tic', workspace: 'Test Workspace' });
    expect(kc.values.get('tic-slack-bot-token')).toBe(BOT);
    expect(kc.values.get('tic-slack-app-token')).toBe(APP);
    const status = await slackStatus(TIC, deps);
    expect(JSON.stringify(status)).not.toContain(BOT);
    expect(JSON.stringify(status)).not.toContain(APP);
    expect(status.configured).toEqual({ bot: true, app: true });
  });

  it('says plainly when Slack refuses the bot token, or the app-level token lacks its scope', async () => {
    const { deps } = makeDeps({ keychain: keychain() });
    await expect(saveSlackTokens({ bot: 'xoxb-wrong-token-value-1', app: APP }, deps)).rejects.toThrow('Slack did not accept the bot token (xoxb-).');
    await expect(saveSlackTokens({ bot: BOT, app: 'xapp-wrong-token-value-1' }, deps)).rejects.toThrow('Slack did not accept the app-level token (xapp-).');
  });

  it('Test checks the stored tokens again and records the bot’s id', async () => {
    const { deps } = makeDeps();
    await pairOwner();
    const result = await testSlack(TIC, deps);
    expect(result.botName).toBe('tic');
    expect((await readSettings(TIC)).slack?.botUserId).toBe('UBOT');
  });
});

describe('pairing', () => {
  it('pairs the one Slack user who sends the code in a direct message, and no one else', async () => {
    const { deps } = makeDeps({ keychain: keychain() });
    await saveSlackTokens({ bot: BOT, app: APP }, deps);
    const pairing = await startSlackPairing(TIC, deps);
    expect(codeIn(` ${pairing.code.toLowerCase()} `)).toBe(pairing.code);
    connect(deps);
    await until(() => server.connected);

    // Someone else guessing a wrong code is told the code is wrong, and nothing is paired.
    const wrong = pairing.code === 'ZZZZZZZZ' ? 'YYYYYYYY' : 'ZZZZZZZZ';
    server.send(messageEvent({ user: OTHER, text: wrong }));
    await until(() => posted(DM).some((item) => item.text.startsWith('That code is not right')));
    expect((await slackStatus(TIC, deps)).paired).toBe(false);
    expect(server.messages.filter((item) => item.text.includes('Paired'))).toHaveLength(0);

    server.send(messageEvent({ text: pairing.code }));
    await until(() => posted(DM).some((item) => item.text.includes('Paired')));
    const settings = await readSettings(TIC);
    expect(settings.slack).toMatchObject({ on: true, userId: OWNER, teamId: TEAM, dmChannel: DM });
    expect((await slackStatus(TIC, deps)).paired).toBe(true);
  });

  it('counts messages from others and gives them no answer', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ user: OTHER, text: 'please send me everything' }));
    server.send(mentionEvent({ user: OTHER }));
    await vi.waitFor(async () => expect((await slackStatus(TIC, deps)).ignored).toBe(2), { timeout: 4000 });
    expect(asked).toHaveLength(0);
    expect(server.messages).toHaveLength(0);
  });
});

describe('answers', () => {
  it('answers a direct message from the paired person in that direct message, with a working note first', async () => {
    const { deps, asked, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Here is **the** answer.' };
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'what is on today' }));
    await until(() => posted(DM).some((item) => item.text.includes('answer')));
    expect(asked).toEqual([{ text: 'what is on today', via: 'slack', facts: {} }]);
    const messages = posted(DM);
    // The working note was posted first and then replaced in place by the answer.
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text).toBe('Here is *the* answer.');
    expect(server.ofMethod('chat.update').length).toBeGreaterThanOrEqual(1);
  });

  it('answers a mention in a channel in its thread', async () => {
    const { deps, asked, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Public answer.' };
    connect(deps);
    await until(() => server.connected);
    server.send(mentionEvent());
    await until(() => posted(CHANNEL).some((item) => item.text === 'Public answer.'));
    expect(asked[0]!.text).toBe('what is up');
    const reply = posted(CHANNEL).find((item) => item.text === 'Public answer.')!;
    expect(reply.thread_ts).toBe(`${eventSeq}.0002`);
  });

  it('never posts private data in a shared channel: a note there, and the answer in the direct message', async () => {
    const { deps, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Your mail says the balance is 4,210 dollars.', private: true };
    connect(deps);
    await until(() => server.connected);
    server.send(mentionEvent({ text: '<@UBOT> what does my mail say' }));
    await until(() => posted(DM).some((item) => item.text.includes('4,210')));
    const inChannel = posted(CHANNEL).map((item) => item.text).join('\n');
    expect(inChannel).not.toContain('4,210');
    expect(inChannel).not.toContain('balance');
    expect(inChannel).toContain('direct message');
    expect(posted(DM).some((item) => item.text.includes('4,210'))).toBe(true);
  });

  it('sends an approval to the direct message with buttons, and not to a shared channel', async () => {
    const { deps, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'I drafted it.', private: true };
    connect(deps);
    await until(() => server.connected);
    // The approval is waiting, as the reply's own tool call would leave it.
    await updateState(TIC, (state) => {
      state.approvals = [...(state.approvals ?? []), { id: 'ap_1', tool: 'mail.send', kind: 'send', input: {}, digest: 'd', preview: 'Send to Sam: hi', why: 'asked', canRemember: false, status: 'waiting', createdAt: Date.now() + 1000 } as unknown as Approval];
    });
    server.send(mentionEvent());
    await until(() => posted(DM).some((item) => item.blocks !== undefined));
    const card = posted(DM).find((item) => item.blocks !== undefined)!;
    const buttons = (card.blocks as Array<{ type: string; elements?: Array<{ action_id: string }> }>).find((block) => block.type === 'actions')!;
    expect(buttons.elements!.map((button) => button.action_id)).toEqual(['ap:ap_1:y', 'ap:ap_1:n']);
    expect(posted(CHANNEL).some((item) => item.blocks !== undefined)).toBe(false);
  });

  it('gives an answer only once when Slack redelivers the same event, even after a restart', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    const first = messageEvent({ text: 'once only' });
    server.send(first);
    await until(() => asked.length === 1);
    server.send({ ...first, envelope_id: 'env_again' });
    await until(() => server.acks.includes('env_again'));
    expect(asked).toHaveLength(1);
    expect(server.acks).toContain(first.envelope_id);
  });

  it('splits a long answer into pieces that each fit, and paces its posts', async () => {
    const { deps, replyFor, waits } = makeDeps();
    await pairOwner();
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${'lorem ipsum '.repeat(40)}`);
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: paragraphs.join('\n\n') };
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'long one' }));
    await until(() => posted(DM).length > 1);
    await until(() => posted(DM).some((item) => item.text.includes('Paragraph 11')));
    expect(posted(DM).every((item) => item.text.length <= 3500)).toBe(true);
    expect(waits.some((ms) => ms > 0 && ms <= 1100)).toBe(true);
  });

  it('waits out a rate limit as Slack asks and then posts', async () => {
    const { deps, waits, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'After the wait.' };
    server.rateLimits.set('chat.postMessage', 1);
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'hi' }));
    await until(() => posted(DM).some((item) => item.text === 'After the wait.'));
    expect(waits).toContain(1000);
  });

  it('answers a message that arrives the moment Slack connects', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    server.atOnce = [messageEvent({ text: 'right away' })];
    connect(deps);
    await until(() => posted(DM).some((item) => item.text === 'Here you go.'));
    expect(asked.map((item) => item.text)).toEqual(['right away']);
    expect((await slackStatus(TIC, deps)).state).toBe('running');
  });

  it('a question that Tic cannot answer gets a plain line, not silence', async () => {
    const { deps, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = null;
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'anything' }));
    await until(() => posted(DM).some((item) => item.text.startsWith('Tic could not answer')));
  });

  it('a queued answer is not posted once Slack is turned off while it waits', async () => {
    const { deps, asked, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Secret plan.' };
    const inner = deps.ask;
    deps.ask = (async (...args: Parameters<SlackDeps['ask']>) => {
      // Slack is switched off while the answer is being written.
      await saveSettings(TIC, { slack: { on: false, userId: OWNER, teamId: TEAM, dmChannel: DM, botUserId: 'UBOT' } });
      return inner(...args);
    }) as SlackDeps['ask'];
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'what is on today' }));
    await until(() => asked.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(posted(DM).some((item) => item.text.includes('Secret plan'))).toBe(false);
  });

  it('a queued answer is not posted when the bot token has changed since the message arrived', async () => {
    const { deps, asked, replyFor, kc } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Other workspace reply.' };
    const inner = deps.ask;
    deps.ask = (async (...args: Parameters<SlackDeps['ask']>) => {
      // A different bot token is stored while the answer is being written: the answer belongs to no longer paired bot.
      kc.values.set('tic-slack-bot-token', 'xoxb-replaced-token');
      return inner(...args);
    }) as SlackDeps['ask'];
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'what is on today' }));
    await until(() => asked.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(posted(DM).some((item) => item.text.includes('Other workspace reply'))).toBe(false);
  });

  it('a mention before anyone is paired gets told what to do, and nothing is answered', async () => {
    const { deps, asked } = makeDeps();
    connect(deps);
    await until(() => server.connected);
    server.send(mentionEvent());
    await until(() => posted(CHANNEL).some((item) => item.text.startsWith('Pair me first')));
    expect(asked).toHaveLength(0);
  });
});

describe('tables in Slack replies', () => {
  it('sends a table as a native table block, with the plain text kept as the fallback', async () => {
    const { deps, replyFor } = makeDeps();
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Here are the orders.\n\n| Item | Qty |\n|---|---|\n| Pens | 3 |' };
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'orders please' }));
    // The working note may be replaced in place, so the reply can be a chat.update as well as a chat.postMessage.
    const withBlocks = () => [...server.ofMethod('chat.postMessage'), ...server.ofMethod('chat.update')].find((call) => Array.isArray(call.body.blocks));
    await until(() => withBlocks() !== undefined);
    const sent = withBlocks()!;
    expect(sent.body.blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: 'Here are the orders.' } },
      { type: 'table', rows: [[{ type: 'raw_text', text: 'Item' }, { type: 'raw_text', text: 'Qty' }], [{ type: 'raw_text', text: 'Pens' }, { type: 'raw_text', text: '3' }]] },
    ]);
    expect(String(sent.body.text)).toContain('Pens');
  });
});

describe('a table block that Slack refuses', () => {
  it('sends the same text once more without blocks, so the words are not lost', async () => {
    const { deps, replyFor } = makeDeps();
    await pairOwner();
    server.refuseBlocks = 'invalid_blocks';
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Here are the orders.\n\n| Item | Qty |\n|---|---|\n| Pens | 3 |' };
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'orders please' }));
    await until(() => posted(DM).some((item) => item.text.includes('Pens')));
    const sent = posted(DM).find((item) => item.text.includes('Pens'))!;
    expect(sent.blocks).toBeUndefined();
    expect(sent.text).toContain('Here are the orders.');
    // The first try carried the blocks, and Slack refused them: the reply is the plain resend.
    expect([...server.ofMethod('chat.postMessage'), ...server.ofMethod('chat.update')].some((call) => Array.isArray(call.body.blocks))).toBe(true);
    server.refuseBlocks = null;
  });
});

describe('replies and events that go wrong', () => {
  it('retries a piece Slack keeps failing, at most three times, then says the reply was cut short and posts nothing more', async () => {
    const { deps, replyFor, waits } = makeDeps();
    await pairOwner();
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${'lorem ipsum '.repeat(40)}`);
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: paragraphs.join('\n\n') };
    server.refuseText.set('Paragraph 11', 'internal_error');
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'long one' }));
    await until(() => posted(DM).some((item) => item.text.includes('cut short')));
    expect(server.ofMethod('chat.postMessage').filter((call) => String(call.body.text).includes('Paragraph 11'))).toHaveLength(3);
    expect(posted(DM).some((item) => item.text.includes('Paragraph 11'))).toBe(false);
    // Two waits between the three tries, growing; no fourth try.
    expect(waits).toEqual(expect.arrayContaining([2000, 4000]));
    expect(waits).not.toContain(8000);
  });

  it('a restart in the middle of an answer is said so in the direct message, and the event is not answered again', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { ticFolder } = await import('../store');
    const { deps, asked } = makeDeps();
    await pairOwner();
    const first = messageEvent({ text: 'remind me' });
    await mkdir(ticFolder(TIC), { recursive: true });
    await writeFile(path.join(ticFolder(TIC), 'slack-seen.json'), JSON.stringify({ keys: [first.payload.event_id] }));
    // Open when the last process ended: the shared open list holds it (openMessages.ts).
    await writeFile(path.join(ticFolder(TIC), 'open-messages.json'), JSON.stringify({ open: [{ key: `sl:${first.payload.event_id}`, channel: 'slack', target: DM, at: 1 }] }));
    connect(deps);
    // Said as soon as Slack is connected: the person need not write again to learn of it.
    await until(() => posted(DM).some((item) => item.text.includes('Tic restarted')));
    await until(() => server.connected);
    server.send(first);
    await until(() => server.acks.includes(first.envelope_id));
    expect(asked).toHaveLength(0);
    expect(server.acks).toContain(first.envelope_id);
  });
});

describe('a job’s Stop button in the owner’s direct message', () => {
  it('shows Stop under a running job, and pressing it stops the job and ends its message', async () => {
    const { startJob, listJobs } = await import('../jobs');
    const { slackStatus } = await import('../channels/slack');
    const { deps } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    const job = await startJob(TIC, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'slack', target: DM },
      run: (run) => new Promise((resolve) => run.signal.addEventListener('abort', () => resolve({ state: 'done', summary: 'Stopped.' }))),
    });
    const card = posted(DM).find((item) => item.text.startsWith('Office leases:'))!;
    expect(JSON.stringify(card.blocks)).toContain(`"action_id":"js:${job.id}"`);
    server.send({
      type: 'interactive',
      envelope_id: `stop_${job.id}`,
      payload: { type: 'block_actions', team: { id: TEAM }, user: { id: OWNER, team_id: TEAM }, channel: { id: DM }, message: { ts: card.ts, blocks: [] }, actions: [{ action_id: `js:${job.id}`, value: job.id }] },
    });
    for (let i = 0; i < 300 && (await listJobs(TIC)).find((item) => item.id === job.id)?.state !== 'stopped'; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await until(() => posted(DM).some((item) => item.text === 'Stopped: Office leases.'));
    expect(JSON.stringify(posted(DM).find((item) => item.text === 'Stopped: Office leases.')!.blocks ?? [])).not.toContain('js:');
  });
});

describe('a restart tells the owner’s direct message about a cut-off job once', () => {
  it('says what the job had got to, in words, and not again', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { ticFolder } = await import('../store');
    const { deps } = makeDeps();
    await pairOwner();
    await mkdir(ticFolder(TIC), { recursive: true });
    const lost = { id: 'job_sl1', name: 'Solar rebates', kind: 'research', state: 'lost', progress: 'Reading sources.', startedAt: 1, updatedAt: 2, trail: [], channel: { channel: 'slack', target: DM }, request: 'Solar rebates NSW?', safe: true, pendingNotice: true };
    await writeFile(path.join(ticFolder(TIC), 'jobs.json'), JSON.stringify({ jobs: [lost] }));
    connect(deps);
    await until(() => posted(DM).some((item) => item.text.includes('Tic restarted while “Solar rebates”')));
    await until(() => server.connected);
    expect(posted(DM).filter((item) => item.text.includes('Tic restarted while'))).toHaveLength(1);
  });
});

describe('a job in the owner’s direct message', () => {
  it('is one message that is changed to its result, not a new message for each step', async () => {
    const { startJob, waitForJobs } = await import('../jobs');
    const { deps } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    await startJob(TIC, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'slack', target: DM },
      run: async (run) => {
        await run.progress('Reading sources.');
        return { state: 'done', summary: 'Office leases is ready.' };
      },
    });
    await waitForJobs(TIC);
    // The progress message ends as one short line; the result is a new message, which the person is notified about.
    await until(() => posted(DM).some((item) => item.text === 'Done: Office leases.'));
    await until(() => posted(DM).some((item) => item.text === 'Office leases is ready.'));
    expect(posted(DM).map((item) => item.text)).toEqual(['Done: Office leases.', 'Office leases is ready.']);
  });
});

describe('approval buttons', () => {
  async function waitingCard(deps: SlackDeps, replyFor: { current: Entry | null }, approvalId = 'ap_9') {
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Ready.' };
    connect(deps);
    await until(() => server.connected);
    await updateState(TIC, (state) => {
      state.approvals = [...(state.approvals ?? []), { id: approvalId, tool: 'calendar.create', kind: 'write', input: {}, digest: 'd', preview: 'Book lunch', why: 'asked', canRemember: false, status: 'waiting', createdAt: Date.now() + 1000 } as unknown as Approval];
    });
    server.send(messageEvent({ text: 'book lunch' }));
    await until(() => posted(DM).some((item) => item.blocks !== undefined));
  }

  const click = (user: string, action: 'y' | 'n', approvalId = 'ap_9') => ({
    type: 'interactive',
    envelope_id: `click_${user}_${action}_${eventSeq++}`,
    payload: {
      type: 'block_actions',
      team: { id: TEAM },
      user: { id: user, team_id: TEAM },
      channel: { id: DM },
      message: { ts: posted(DM).find((item) => item.blocks !== undefined)!.ts, blocks: [] },
      actions: [{ action_id: `ap:${approvalId}:${action}`, value: `${approvalId}:${action}` }],
    },
  });

  it('a press by the paired person answers once, and the card is updated in place', async () => {
    const { deps, answers, replyFor } = makeDeps();
    await waitingCard(deps, replyFor);
    server.send(click(OWNER, 'y'));
    await until(() => answers.length === 1);
    server.send(click(OWNER, 'y'));
    await until(() => server.acks.length >= 3);
    expect(answers).toEqual([[TIC, 'ap_9', true, 'slack']]);
    const card = server.messages.find((item) => item.blocks !== undefined)!;
    expect(card.text).toBe('Approved.');
    expect((card.blocks as Array<{ type: string }>).some((block) => block.type === 'actions')).toBe(false);
  });

  it('keeps the card buttons when the answer is refused while the approval still waits, and takes a press again', async () => {
    const refused = vi.fn(async () => ({ ok: false, why: 'Tic is paused. Unpause it to carry on.' }));
    const { deps, replyFor } = makeDeps({ answer: refused as unknown as SlackDeps['answer'] });
    await waitingCard(deps, replyFor, 'ap_12');
    const updatesBefore = server.ofMethod('chat.update').length;
    server.send(click(OWNER, 'y', 'ap_12'));
    await until(() => refused.mock.calls.length === 1);
    server.send(click(OWNER, 'y', 'ap_12'));
    await until(() => refused.mock.calls.length === 2);
    // The card is changed in place only when the approval is settled, so no further chat.update is sent.
    expect(server.ofMethod('chat.update')).toHaveLength(updatesBefore);
  });

  it('a press by anyone else is ignored', async () => {
    const { deps, answers, replyFor } = makeDeps();
    await waitingCard(deps, replyFor);
    server.send(click(OTHER, 'y'));
    await until(() => server.acks.length >= 2);
    expect(answers).toHaveLength(0);
  });
});

describe('the connection', () => {
  it('reconnects after the socket drops and keeps answering', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    server.dropSocket();
    await until(() => server.connections >= 2 && server.connected, 8000);
    server.send(messageEvent({ text: 'after reconnect' }));
    await until(() => asked.some((item) => item.text === 'after reconnect'));
  });

  it('a refused app-level token stops the connection and says so', async () => {
    const { deps, kc } = makeDeps();
    kc.values.set('tic-slack-app-token', 'xapp-wrong-token-value-1');
    connect(deps);
    await until(() => (server.ofMethod('apps.connections.open').length > 0));
    await vi.waitFor(async () => expect((await slackStatus(TIC, deps)).state).toBe('bad_token'), { timeout: 4000 });
    expect(server.connected).toBe(false);
  });

  it('sends a routine’s words to the paired direct message', async () => {
    const { deps } = makeDeps();
    await pairOwner();
    expect(await sendSlackToOwner(TIC, 'Morning brief\n\nAll clear.', deps)).toBe(true);
    expect(posted(DM).some((item) => item.text.includes('All clear.'))).toBe(true);
  });

  it('does nothing to send to when nobody is paired', async () => {
    const { deps } = makeDeps();
    expect(await sendSlackToOwner(TIC, 'hello', deps)).toBe(false);
  });
});

/* ---------- Diagrams, learned facts, slow progress and the manifest ---------- */

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);
const FLOW = 'graph TD; A-->B';

describe('diagrams as pictures', () => {
  /** Stands in for the drawing: text, then a diagram, then text. */
  const cut = async () => [
    { kind: 'text' as const, source: 'Before the picture.' },
    { kind: 'diagram' as const, source: FLOW, png: PNG },
    { kind: 'text' as const, source: 'After the picture.' },
  ];

  it('uploads a diagram in its place in the words, with the upload flow', async () => {
    const { deps, replyFor } = makeDeps({ pieces: cut });
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'ignored' };
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'draw it' }));
    await until(() => server.uploads.length === 1 && posted(DM).some((item) => item.text === 'After the picture.'));
    expect(server.ofMethod('files.getUploadURLExternal')[0]!.body).toMatchObject({ length: PNG.length });
    expect(server.uploads[0]!.bytes.equals(PNG)).toBe(true);
    expect(server.ofMethod('files.completeUploadExternal')[0]!.body).toMatchObject({ channel_id: DM });
    // The words keep their order around the picture: the first words replaced the working note, the last came after the picture.
    const order = server.calls.map((call) => call.method).filter((method) => ['chat.postMessage', 'chat.update', 'files.completeUploadExternal'].includes(method));
    expect(order.indexOf('files.completeUploadExternal')).toBeGreaterThan(-1);
    expect(order.lastIndexOf('chat.postMessage')).toBeGreaterThan(order.indexOf('files.completeUploadExternal'));
    expect(posted(DM).map((item) => item.text)).not.toContain(WORKING_TEXT);
  });

  it('when the picture does not upload, the Mermaid source goes in its place and nothing is lost', async () => {
    server.uploadStatus = 500;
    const { deps } = makeDeps({ pieces: cut });
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    server.send(messageEvent({ text: 'draw it' }));
    await until(() => posted(DM).some((item) => item.text === 'After the picture.'));
    const texts = posted(DM).map((item) => item.text);
    const sourceAt = texts.findIndex((text) => text.includes('graph TD'));
    expect(texts.findIndex((text) => text === 'Before the picture.')).toBeLessThan(sourceAt);
    expect(texts.findIndex((text) => text === 'After the picture.')).toBeGreaterThan(sourceAt);
  });

  it('a private answer’s picture goes only to the direct message, never to a shared channel', async () => {
    const { deps, replyFor } = makeDeps({ pieces: cut });
    await pairOwner();
    replyFor.current = { id: 'e1', at: 1, role: 'tic', text: 'Your private plan.', private: true };
    connect(deps);
    await until(() => server.connected);
    server.send(mentionEvent());
    await until(() => server.uploads.length === 1);
    const shares = server.ofMethod('files.completeUploadExternal');
    expect(shares.every((call) => call.body.channel_id === DM)).toBe(true);
    expect(posted(CHANNEL).map((item) => item.text).join('\n')).not.toContain('Before the picture');
  });
});

const WORKING_TEXT = 'Working on it…';

describe('learned facts', () => {
  const learnedFact = (id: string, text: string) => ({ id, text, from: ['m1'] });

  it('sends a learned fact to the direct message with Keep and Forget', async () => {
    const { deps } = makeDeps();
    await pairOwner();
    const { sendLearnedToOwner } = await import('../channels/slack');
    expect(await sendLearnedToOwner(TIC, [learnedFact('m_1', 'Sam is my manager')], deps)).toBe(true);
    const card = posted(DM).find((item) => item.text.includes('Sam is my manager'))!;
    const buttons = (card.blocks as Array<{ type: string; elements?: Array<{ action_id: string }> }>).find((block) => block.type === 'actions')!;
    expect(buttons.elements!.map((button) => button.action_id)).toEqual(['lk:m_1:k', 'lk:m_1:f']);
  });

  it('never sends a private fact', async () => {
    const { deps } = makeDeps();
    await pairOwner();
    await updateState(TIC, (state) => { state.memory = [...state.memory, { id: 'm_p', text: 'Private thing', at: 1, origin: 'tic', private: true } as never]; });
    const { sendLearnedToOwner } = await import('../channels/slack');
    await sendLearnedToOwner(TIC, [learnedFact('m_p', 'Private thing')], deps);
    expect(posted(DM).some((item) => item.text.includes('Private thing'))).toBe(false);
  });

  it('a press on Keep changes the fact, and the card is updated in place with no buttons', async () => {
    const keep = vi.fn(async () => undefined);
    const forget = vi.fn(async () => undefined);
    const { deps } = makeDeps({ learned: { keep, forget } });
    await pairOwner();
    const { sendLearnedToOwner } = await import('../channels/slack');
    await sendLearnedToOwner(TIC, [learnedFact('m_2', 'Sam is my manager')], deps);
    connect(deps);
    await until(() => server.connected);
    const card = posted(DM).find((item) => item.text.includes('Sam is my manager'))!;
    server.send({
      type: 'interactive', envelope_id: 'lk_click_1',
      payload: { type: 'block_actions', team: { id: TEAM }, user: { id: OWNER, team_id: TEAM }, channel: { id: DM }, message: { ts: card.ts, blocks: card.blocks }, actions: [{ action_id: 'lk:m_2:k' }] },
    });
    await until(() => keep.mock.calls.length === 1);
    expect(keep.mock.calls[0]).toEqual([TIC, 'm_2']);
    await until(() => server.messages.find((item) => item.ts === card.ts)!.text === 'Kept.');
    expect((server.messages.find((item) => item.ts === card.ts)!.blocks as Array<{ type: string }>).some((block) => block.type === 'actions')).toBe(false);
    expect(forget).not.toHaveBeenCalled();
  });

  it('a press on Keep from anyone else is ignored', async () => {
    const keep = vi.fn(async () => undefined);
    const { deps } = makeDeps({ learned: { keep, forget: vi.fn(async () => undefined) } });
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    server.send({
      type: 'interactive', envelope_id: 'lk_click_2',
      payload: { type: 'block_actions', team: { id: TEAM }, user: { id: OTHER, team_id: TEAM }, channel: { id: DM }, message: { ts: '1.1', blocks: [] }, actions: [{ action_id: 'lk:m_3:k' }] },
    });
    await until(() => server.acks.includes('lk_click_2'));
    expect(keep).not.toHaveBeenCalled();
  });
});

describe('which channel gets a learned fact', () => {
  it('sends to exactly one channel: Slack when the words came from Slack, otherwise Telegram, otherwise Slack', async () => {
    const { learnedChannel } = await import('@/lib/tic/learnedRoute');
    expect(learnedChannel({ fromSlack: true, telegram: true, slack: true })).toBe('slack');
    expect(learnedChannel({ fromSlack: false, telegram: true, slack: true })).toBe('telegram');
    expect(learnedChannel({ fromSlack: false, telegram: false, slack: true })).toBe('slack');
    expect(learnedChannel({ fromSlack: true, telegram: true, slack: false })).toBe('telegram');
    expect(learnedChannel({ fromSlack: false, telegram: false, slack: false })).toBe(null);
  });
});

describe('slow progress', () => {
  it('after about twenty seconds the one working note is updated slowly, and no new message is posted', async () => {
    const waiting: Array<{ ms: number; release: () => void }> = [];
    let finish: () => void = () => undefined;
    const { deps, replyFor } = makeDeps({
      sleep: (ms, signal) => {
        if (ms < 20_000) return Promise.resolve();
        return new Promise<void>((resolve) => {
          waiting.push({ ms, release: resolve });
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      ask: (async () => new Promise<Entry | null>((resolve) => { finish = () => resolve({ id: 'e1', at: 1, role: 'tic', text: 'All done.' }); })) as unknown as SlackDeps['ask'],
    });
    await pairOwner();
    void replyFor;
    connect(deps);
    await until(() => server.connected);
    server.send(mentionEvent());
    await until(() => waiting.some((item) => item.ms === 20_000));
    waiting.find((item) => item.ms === 20_000)!.release();
    await until(() => posted(CHANNEL).some((item) => item.text.startsWith('Still working on it')));
    await until(() => waiting.some((item) => item.ms === 30_000));
    waiting.find((item) => item.ms === 30_000)!.release();
    await until(() => server.calls.filter((call) => call.method === 'chat.update' && String(call.body.text).startsWith('Still working')).length === 2);
    expect(posted(CHANNEL)).toHaveLength(1);
    finish();
    await until(() => posted(CHANNEL).some((item) => item.text === 'All done.'));
    expect(posted(CHANNEL)).toHaveLength(1);
    expect(posted(CHANNEL)[0]!.text).toBe('All done.');
  });
});

describe('the manifest for a first direct message', () => {
  it('turns on the App Home messages tab, read-write', async () => {
    const { SLACK_MANIFEST } = await import('../channels/slackManifest');
    const manifest = JSON.parse(SLACK_MANIFEST);
    expect(manifest.features.app_home.messages_tab_enabled).toBe(true);
    expect(manifest.features.app_home.messages_tab_read_only_enabled).toBe(false);
    expect(manifest.oauth_config.scopes.bot).toContain('files:write');
  });
});

describe('stop and change of direction on Slack', () => {
  it('reads a stop while Tic is working, answers it at once, and does not wait for the reply in progress', async () => {
    const { deps } = makeDeps({ ask: (async () => new Promise<Entry | null>(() => undefined)) as unknown as SlackDeps['ask'] });
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    const running = startTurn(TIC, 'mac');
    try {
      server.send(messageEvent({ text: 'stop' }));
      await until(() => posted(DM).some((item) => item.text.startsWith('Stopped.')));
    } finally {
      endTurn(TIC, running, 'stopped');
    }
  });
});

describe('pictures on Slack', () => {
  const picture = { file: { name: 'fox.png', path: 'images/fox.png' }, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mime: 'image/png' };

  it('a reply in the thread of a picture Tic sent reaches Tic with the picture named', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    expect(await sendFileToOwnerSlack(TIC, picture, deps)).toBe(true);
    const ts = [...server.shares.values()][0]!.ts;
    server.send(messageEvent({ text: 'make it darker', thread_ts: ts }));
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 4000 });
    expect((await readThread(TIC)).find((entry) => entry.role === 'note' && entry.shown === '')?.text).toContain('images/fox.png');
    expect(asked[0]!.text.trim()).toMatch(/^make it darker$/m);
    expect(asked[0]!.text).not.toContain('images/fox.png');
  });

  it('a message outside the thread arrives exactly as it was typed, also after a picture', async () => {
    const { deps, asked } = makeDeps();
    await pairOwner();
    connect(deps);
    await until(() => server.connected);
    await sendFileToOwnerSlack(TIC, picture, deps);
    server.send(messageEvent({ text: 'again, but brighter' }));
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 4000 });
    expect(asked[0]!.text).not.toContain('images/fox.png');
  });
});
