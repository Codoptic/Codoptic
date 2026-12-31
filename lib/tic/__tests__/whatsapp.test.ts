// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  linkWhatsApp, sendFileToOwnerWhatsApp, sendToOwn, sendWhatsAppToOwner, startWhatsApp, unlinkWhatsApp, whatsappStatus,
  type WhatsAppDeps, type WhatsAppLink, type WhatsAppSocket,
} from '../channels/whatsapp';
import { settleOpen } from '../openMessages';
import { credentialFiles, decodeCredentials, encodeCredentials, keyStore, loadCredentials, saveCredentials, whatsAppFolder } from '../channels/whatsappAuth';
import { WHATSAPP_PIECE } from '../channels/whatsappFormat';
import { endTurn, startTurn } from '../live';
import { readSettings, saveSettings } from '../settings';
import { readThread, ticFolder } from '../store';
import type { Entry } from '../types';

const OWN = '61400000000@s.whatsapp.net';
const OWN_DEVICE = '61400000000:3@s.whatsapp.net';
const OWN_LID = '999@lid';
const OTHER = '61455555555@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';
const BROADCAST = 'status@broadcast';

let stateDir: string;
let previousStateDir: string | undefined;
let stops: Array<() => void> = [];
let counter = 0;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-whatsapp-'));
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

/** Each test has its own Tic, so the channel's shared state never leaks between tests. */
const newTic = () => `tic_wa_${++counter}`;

/* ---------- A fake socket: the library's events and sends, with nothing on the network. ---------- */

class FakeSocket implements WhatsAppSocket {
  handlers = new Map<string, Array<(data: unknown) => void>>();
  user: { id?: string; lid?: string } = { id: OWN_DEVICE, lid: OWN_LID };
  sent: Array<{ jid: string; content: Record<string, unknown>; messageId?: string }> = [];
  /** A send whose content matches this throws, as a dropped connection would. */
  failWhen: ((content: Record<string, unknown>) => boolean) | null = null;
  logouts = 0;
  ended = 0;
  ev = {
    on: (name: string, listener: (data: unknown) => void) => {
      this.handlers.set(name, [...(this.handlers.get(name) ?? []), listener]);
    },
  };

  async sendMessage(jid: string, content: Record<string, unknown>, options?: { messageId?: string }): Promise<unknown> {
    if (this.failWhen?.(content)) throw new Error('connection closed');
    this.sent.push({ jid, content, messageId: options?.messageId });
    return { key: { id: options?.messageId } };
  }

  async logout(): Promise<void> {
    this.logouts += 1;
  }

  end(): void {
    this.ended += 1;
  }

  emit(name: string, data: unknown): void {
    for (const listener of this.handlers.get(name) ?? []) listener(data);
  }

  /** Words Tic sent to the owner's own chat, in order. */
  texts(): string[] {
    return this.sent.map((item) => String(item.content.text ?? ''));
  }
}

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Like until, for a check that has to ask the channel (an async status read). */
async function untilAsync(check: () => Promise<boolean>, ms = 4000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function makeDeps(over: Partial<WhatsAppDeps> = {}) {
  const sockets: FakeSocket[] = [];
  const opened: number[] = [];
  const asks: Array<{ text: string; via: string; facts: unknown }> = [];
  const answers: Array<[string, string, boolean, boolean, string]> = [];
  const waits: number[] = [];
  const reply = { current: { id: 'e1', at: 1, role: 'tic', text: 'Here you go.' } as Entry | null };
  const deps: WhatsAppDeps = {
    now: () => Date.now(),
    sleep: async (ms) => { waits.push(ms); },
    ask: async (_ticId, text, via, facts) => {
      asks.push({ text, via, facts });
      return reply.current;
    },
    answer: async (_ticId, approvalId, yes, remember, via) => {
      answers.push([_ticId, approvalId, yes, remember, via]);
      return { ok: true };
    },
    authDir: () => path.join(stateDir, 'whatsapp'),
    freshCredentials: async () => ({ registered: false, marker: 'fresh' }),
    open: async () => {
      const sock = new FakeSocket();
      sockets.push(sock);
      opened.push(sockets.length);
      return sock;
    },
    download: async () => Buffer.from('file-bytes'),
    qrImage: async (text) => `data:image/png;base64,QR-${text}`,
    pieces: async (markdown) => [{ kind: 'text', source: markdown }],
    media: { transcribe: async () => ({ text: 'heard this' }) },
    ...over,
  };
  return { deps, sockets, opened, asks, answers, waits, reply };
}

/** A message in one chat, as the library delivers it. Sent by the person (fromMe) unless said otherwise. */
function message(id: string, remote: string, content: Record<string, unknown>, fromMe = true) {
  return { key: { remoteJid: remote, fromMe, id }, message: content };
}

const text = (id: string, body: string, remote = OWN) => message(id, remote, { conversation: body });

/** Links a Tic that already has a saved device, starts it, and waits for the connection to open. */
async function connectedTic(deps: WhatsAppDeps, sockets: FakeSocket[]) {
  const tic = newTic();
  await saveCredentials(path.join(stateDir, 'whatsapp'), { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
  stops.push(startWhatsApp(tic, deps));
  await until(() => sockets.length === 1);
  sockets[0]!.emit('connection.update', { connection: 'open' });
  await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'running');
  return tic;
}

async function upsert(sock: FakeSocket, messages: unknown[], type = 'notify') {
  sock.emit('messages.upsert', { messages, type });
}

/* ---------- Tests ---------- */

describe('saved keys', () => {
  it('reads a Buffer back as a Buffer, in the credentials and in the key store', async () => {
    const creds = { noiseKey: { private: Buffer.from([1, 2, 3]) }, bare: new Uint8Array([4, 5]) };
    const back = decodeCredentials<typeof creds>(encodeCredentials(creds));
    expect(Buffer.isBuffer(back.noiseKey.private)).toBe(true);
    expect([...back.noiseKey.private]).toEqual([1, 2, 3]);
    expect(Buffer.isBuffer(back.bare)).toBe(true);
    await keyStore(whatsAppFolder()).set({ 'pre-key': { '1': { private: Buffer.from([9]) } } });
    const read = (await keyStore(whatsAppFolder()).get('pre-key', ['1'])) as Record<string, { private: Buffer }>;
    expect(Buffer.isBuffer(read['1']?.private)).toBe(true);
  });

  it('still reads keys saved as a list of numbers', () => {
    const back = decodeCredentials<{ k: Buffer }>('{"k":{"type":"Buffer","data":[1,2,3]}}');
    expect(Buffer.isBuffer(back.k)).toBe(true);
    expect([...back.k]).toEqual([1, 2, 3]);
  });
});

describe('linking', () => {
  it('keeps the credentials in a 0700 folder with 0600 files, and never in the repository', async () => {
    const { deps, sockets } = makeDeps();
    const tic = newTic();
    await linkWhatsApp(tic, deps);
    await until(() => sockets.length === 1);
    const dir = path.join(stateDir, 'whatsapp');
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    const files = await credentialFiles(dir);
    expect(files).toContain('creds.json');
    for (const name of files) expect((await stat(path.join(dir, name))).mode & 0o777).toBe(0o600);
  });

  it('shows the QR code while waiting, and is running once the device is linked', async () => {
    const { deps, sockets } = makeDeps();
    const tic = newTic();
    await linkWhatsApp(tic, deps);
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { qr: 'SCAN-ME' });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).qr === 'data:image/png;base64,QR-SCAN-ME');
    // What the library saves after a QR scan, before the connection opens: the account, and no registered flag.
    sockets[0]!.emit('creds.update', { account: { details: 'signed' }, me: { id: OWN_DEVICE, lid: OWN_LID } });
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'running');
    // The number and the credentials are written just after the connection opens.
    await untilAsync(async () => Boolean((await readSettings(tic)).whatsapp?.jid) && (await whatsappStatus(tic, deps)).linked);
    const status = await whatsappStatus(tic, deps);
    expect(status.linked).toBe(true);
    expect(status.qr).toBeUndefined();
    expect((await readSettings(tic)).whatsapp).toEqual({ on: true, jid: OWN });
  });

  it('unlink logs out, deletes the credentials, and switches WhatsApp off for this Tic', async () => {
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    await unlinkWhatsApp(tic, deps);
    expect(sockets[0]!.logouts).toBe(1);
    await expect(readFile(path.join(stateDir, 'whatsapp', 'creds.json'), 'utf8')).rejects.toThrow();
    expect((await readSettings(tic)).whatsapp?.on).toBe(false);
    expect((await whatsappStatus(tic, deps)).state).toBe('off');
  });
});

describe('which chat is read', () => {
  it('answers the person’s own “Message yourself” chat, and only that', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('m1', 'remind me at five')]);
    await until(() => asks.length === 1);
    expect(asks[0]).toMatchObject({ text: 'remind me at five', via: 'whatsapp' });
    await until(() => sockets[0]!.sent.length === 1);
    expect(sockets[0]!.sent[0]!.jid).toBe(OWN);
  });

  it('ignores every other chat, group, status and broadcast: nothing is asked, sent or stored', async () => {
    const { deps, sockets, asks } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [
      text('o1', 'hello', OTHER),
      text('g1', 'hello group', GROUP),
      text('b1', 'status words', BROADCAST),
      text('n1', 'newsletter words', '120363111111111111@newsletter'),
    ], 'notify');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asks).toHaveLength(0);
    expect(sockets[0]!.sent).toHaveLength(0);
    await expect(readFile(path.join(ticFolder(tic), 'whatsapp-seen.json'), 'utf8')).rejects.toThrow();
  });

  it('answers nothing that was not sent from the person’s own account', async () => {
    const { deps, sockets, asks, answers } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [message('x1', OWN, { conversation: 'yes approval_abc' }, false)]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asks).toHaveLength(0);
    expect(answers).toHaveLength(0);
  });

  it('leaves notes already in that chat before the link unanswered, and answers newer ones', async () => {
    const { deps, sockets, asks } = makeDeps();
    const tic = newTic();
    await linkWhatsApp(tic, deps);
    await until(() => sockets.length === 1);
    sockets[0]!.emit('creds.update', { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'running');
    const seconds = Math.floor(Date.now() / 1000);
    await upsert(sockets[0]!, [{ ...text('old', 'an old shopping list'), messageTimestamp: seconds - 3600 }], 'append');
    await upsert(sockets[0]!, [{ ...text('new', 'what is on today?'), messageTimestamp: seconds }]);
    await until(() => asks.length === 1);
    expect(asks[0]).toMatchObject({ text: 'what is on today?' });
  });

  it('answers the same chat under its linked identity too', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('m2', 'hello from the other id', OWN_LID)], 'append');
    await until(() => asks.length === 1);
  });
});

describe('Tic’s own answers', () => {
  it('does not answer its own reply when it comes back as “from me”', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('m3', 'first question')]);
    await until(() => sockets[0]!.sent.length >= 1);
    const sentId = sockets[0]!.sent[0]!.messageId!;
    // The echo of Tic's own answer: from me, in the same chat, with the id Tic sent.
    await upsert(sockets[0]!, [text(sentId, 'Here you go.')], 'notify');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asks).toHaveLength(1);
  });

  it('still answers a message the person typed on their phone, which is also “from me”', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('phone-1', 'typed on my phone')]);
    await until(() => asks.length === 1);
  });

  it('the send refuses any destination but the person’s own chat, and sends nothing', async () => {
    const sock = new FakeSocket();
    const link: WhatsAppLink = { sock, jid: OWN, selfIds: new Set([OWN, OWN_LID]) };
    await expect(sendToOwn(link, OTHER, { text: 'to someone else' }, 'id-1')).rejects.toThrow(/own chat/);
    await expect(sendToOwn(link, GROUP, { text: 'to a group' }, 'id-2')).rejects.toThrow(/own chat/);
    expect(sock.sent).toHaveLength(0);
    await sendToOwn(link, OWN, { text: 'to me' }, 'id-3');
    expect(sock.sent).toEqual([{ jid: OWN, content: { text: 'to me' }, messageId: 'id-3' }]);
  });
});

describe('answers', () => {
  it('splits a long reply into pieces that each fit, in order', async () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${'lorem ipsum '.repeat(40)}`);
    const { deps, sockets, asks, reply } = makeDeps();
    reply.current = { id: 'e1', at: 1, role: 'tic', text: paragraphs.join('\n\n') };
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('m4', 'long one')]);
    await until(() => sockets[0]!.texts().some((item) => item.includes('Paragraph 11')));
    expect(asks).toHaveLength(1);
    expect(sockets[0]!.texts().every((item) => item.length <= WHATSAPP_PIECE)).toBe(true);
  });

  it('a reply that cannot be sent is said so in words, and the rest is not sent', async () => {
    const { deps, sockets, reply } = makeDeps();
    reply.current = { id: 'e1', at: 1, role: 'tic', text: 'Here you go.' };
    const tic = await connectedTic(deps, sockets);
    sockets[0]!.failWhen = (content) => String(content.text ?? '').includes('Here you go');
    await upsert(sockets[0]!, [text('m5', 'hi')]);
    await until(() => sockets[0]!.texts().some((item) => item.includes('could not send its reply')));
    expect(await whatsappStatus(tic, deps)).toMatchObject({ state: 'running' });
  });

  it('a voice note is heard and answered as the words it holds', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [message('v1', OWN, { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, fileLength: 2000 } })]);
    await until(() => asks.length === 1);
    expect(asks[0]!.text).toBe('heard this');
  });

  it('a voice note that was forwarded is not listened to, and says so', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [message('v2', OWN, { audioMessage: { mimetype: 'audio/ogg', ptt: true, fileLength: 2000, contextInfo: { isForwarded: true } } })]);
    await until(() => sockets[0]!.texts().some((item) => item.includes('forwarded')));
    expect(asks).toHaveLength(0);
  });

  it('a message that was forwarded is marked as someone else’s words', async () => {
    const { deps, sockets, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [message('f1', OWN, { extendedTextMessage: { text: 'a forwarded note', contextInfo: { isForwarded: true } } })]);
    await until(() => asks.length === 1);
    expect(asks[0]!.facts).toEqual({ untrusted: true });
  });

  it('a message Tic was stopped in the middle of is not run again, and the person is told', async () => {
    const { deps, sockets, asks } = makeDeps();
    const tic = newTic();
    await mkdir(ticFolder(tic), { recursive: true });
    await writeFile(path.join(ticFolder(tic), 'whatsapp-seen.json'), JSON.stringify({ ids: ['m6'] }));
    // Open when the last process ended: the shared open list holds it (openMessages.ts).
    await writeFile(path.join(ticFolder(tic), 'open-messages.json'), JSON.stringify({ open: [{ key: 'wa:m6', channel: 'whatsapp', target: OWN, at: 1 }] }));
    await saveCredentials(path.join(stateDir, 'whatsapp'), { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
    stops.push(startWhatsApp(tic, deps));
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'running');
    await upsert(sockets[0]!, [text('m6', 'remind me')]);
    await until(() => sockets[0]!.texts().some((item) => item.includes('Tic restarted')));
    expect(asks).toHaveLength(0);
  });

  it('sends a finished job’s result to the owner’s chat as a message of its own', async () => {
    const { startJob, waitForJobs } = await import('../jobs');
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    await startJob(tic, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'whatsapp', target: OWN },
      run: async () => ({ state: 'done', summary: 'Office leases is ready.' }),
    });
    await waitForJobs(tic);
    await until(() => sockets[0]!.texts().includes('Office leases is ready.'));
  });

  it('shows a job in the owner’s own chat as one message, edited to Done, with its result as a message of its own', async () => {
    const { startJob, waitForJobs } = await import('../jobs');
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    await startJob(tic, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'whatsapp', target: OWN },
      run: async (run) => {
        await run.progress('Reading sources.');
        return { state: 'done', summary: 'Office leases is ready.' };
      },
    });
    await waitForJobs(tic);
    await until(() => sockets[0]!.texts().includes('Office leases is ready.'));
    const shown = sockets[0]!.sent.filter((item) => String(item.content.text ?? '').startsWith('Office leases:'));
    expect(shown).toHaveLength(1);
    // The edit names the message it changes: the one the job showed, sent to the owner's own chat.
    const edit = sockets[0]!.sent.find((item) => item.content.text === 'Done: Office leases.');
    expect(edit).toMatchObject({ jid: OWN, content: { edit: { id: shown[0]!.messageId, fromMe: true } } });
  });

  it('after a restart, tells the owner once what a cut-off job had got to, in words', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { jobs } = { jobs: [{ id: 'job_wa1', name: 'Grid storage', kind: 'research', state: 'lost', progress: 'Reading sources.', startedAt: 1, updatedAt: 2, trail: [], channel: { channel: 'whatsapp', target: OWN }, request: 'Grid storage costs?', safe: true, pendingNotice: true }] };
    const { deps, sockets } = makeDeps();
    const tic = newTic();
    await mkdir(ticFolder(tic), { recursive: true });
    await writeFile(path.join(ticFolder(tic), 'jobs.json'), JSON.stringify({ jobs }));
    await saveCredentials(path.join(stateDir, 'whatsapp'), { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
    stops.push(startWhatsApp(tic, deps));
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await until(() => sockets[0]!.texts().some((item) => item.includes('Tic restarted while “Grid storage”')));
    await upsert(sockets[0]!, [text('m20', 'hello')]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sockets[0]!.texts().filter((item) => item.includes('Tic restarted while'))).toHaveLength(1);
    expect(sockets[0]!.texts().find((item) => item.includes('Tic restarted while'))).toContain('Say “continue Grid storage” to start it again.');
  });

  it('says a message cut off by a restart as soon as WhatsApp connects, without waiting for a new message', async () => {
    const { deps, sockets } = makeDeps();
    const tic = newTic();
    await mkdir(ticFolder(tic), { recursive: true });
    await writeFile(path.join(ticFolder(tic), 'open-messages.json'), JSON.stringify({ open: [{ key: 'wa:m7', channel: 'whatsapp', target: OWN, at: 1 }] }));
    await saveCredentials(path.join(stateDir, 'whatsapp'), { registered: true, me: { id: OWN_DEVICE, lid: OWN_LID } });
    stops.push(startWhatsApp(tic, deps));
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { connection: 'open' });
    await until(() => sockets[0]!.texts().some((item) => item.includes('Tic restarted')));
    // Said once: a later message does not repeat it.
    await upsert(sockets[0]!, [text('m8', 'hello')]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sockets[0]!.texts().filter((item) => item.includes('Tic restarted'))).toHaveLength(1);
  });
});

describe('approvals by reply', () => {
  it('a plain “yes” with the approval id is answered by the same check as the buttons, from the own chat', async () => {
    const { deps, sockets, answers } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [text('a1', 'yes a_lkj3k2_ab12')]);
    await until(() => answers.length === 1);
    expect(answers[0]).toEqual([expect.any(String), 'a_lkj3k2_ab12', true, false, 'whatsapp']);
  });

  it('a forwarded “yes” is never an approval', async () => {
    const { deps, sockets, answers, asks } = makeDeps();
    await connectedTic(deps, sockets);
    await upsert(sockets[0]!, [message('a2', OWN, { extendedTextMessage: { text: 'yes a_lkj3k2_ab12', contextInfo: { isForwarded: true } } })]);
    await until(() => asks.length === 1);
    expect(answers).toHaveLength(0);
  });
});

describe('the connection', () => {
  it('reconnects after a dropped connection, with a wait first', async () => {
    const { deps, sockets, waits } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    sockets[0]!.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 408 } } } });
    await until(() => sockets.length === 2);
    expect(waits).toContain(2000);
    expect((await whatsappStatus(tic, deps)).linked).toBe(true);
  });

  it('a device removed in WhatsApp stops, and asks to link again, with no retry', async () => {
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    sockets[0]!.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'relink');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sockets).toHaveLength(1);
    expect((await whatsappStatus(tic, deps)).lastError).toMatch(/Link again/);
  });

  it('a restart asked for by WhatsApp right after linking reconnects at once', async () => {
    const { deps, sockets } = makeDeps();
    const tic = newTic();
    await linkWhatsApp(tic, deps);
    await until(() => sockets.length === 1);
    sockets[0]!.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } });
    await until(() => sockets.length === 2);
  });

  it('a session taken over by another gives the same stop', async () => {
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    sockets[0]!.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 440 } } } });
    await untilAsync(async () => (await whatsappStatus(tic, deps)).state === 'relink');
    expect(sockets).toHaveLength(1);
  });
});

describe('sending to the owner for routines', () => {
  it('sends to the own chat when linked, and reports false when it is not', async () => {
    const { deps, sockets } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    expect(await sendWhatsAppToOwner(tic, 'Morning brief', deps)).toBe(true);
    expect(sockets[0]!.sent.at(-1)!.jid).toBe(OWN);
    expect(await sendWhatsAppToOwner(newTic(), 'Nobody linked', deps)).toBe(false);
  });
});

describe('settings', () => {
  it('stores the switch and the own identifier in the Tic’s settings, and nothing else of the chat', async () => {
    const tic = newTic();
    await saveSettings(tic, { whatsapp: { on: true, jid: OWN } });
    expect(await readSettings(tic)).toMatchObject({ whatsapp: { on: true, jid: OWN } });
    expect(await loadCredentials(path.join(stateDir, 'whatsapp'))).toBeNull();
  });
});

describe('stop and change of direction on WhatsApp', () => {
  it('reads a stop while Tic is working, answers it at once, and does not wait for the reply in progress', async () => {
    const { deps, sockets } = makeDeps({ ask: (async () => new Promise<Entry | null>(() => undefined)) as WhatsAppDeps['ask'] });
    const tic = await connectedTic(deps, sockets);
    const running = startTurn(tic, 'mac');
    try {
      await upsert(sockets[0]!, [text('m7', 'stop')]);
      await until(() => sockets[0]!.texts().some((item) => item.startsWith('Stopped.')));
    } finally {
      endTurn(tic, running, 'stopped');
    }
  });
});

describe('pictures on WhatsApp', () => {
  const picture = { file: { name: 'fox.png', path: 'images/fox.png' }, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mime: 'image/png' };
  // The words a reply carries when it quotes a message: the quoted message's id is its stanzaId.
  const quoting = (id: string, body: string, stanzaId: string) => message(id, OWN, { extendedTextMessage: { text: body, contextInfo: { stanzaId } } });

  it('a reply quoting a picture Tic sent reaches Tic with the picture named', async () => {
    const { deps, sockets, asks } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    expect(await sendFileToOwnerWhatsApp(tic, picture)).toBe(true);
    await until(() => sockets[0]!.sent.length === 1);
    const sentId = sockets[0]!.sent[0]!.messageId!;
    await upsert(sockets[0]!, [quoting('m2', 'make it darker', sentId)]);
    await until(() => asks.length === 1);
    expect((await readThread(tic)).find((entry) => entry.role === 'note' && entry.shown === '')?.text).toContain('images/fox.png');
    expect(asks[0]!.text.trim()).toMatch(/^make it darker$/m);
    expect(asks[0]!.text).not.toContain('images/fox.png');
  });

  it('a message with no quote arrives exactly as it was typed, also after a picture', async () => {
    const { deps, sockets, asks } = makeDeps();
    const tic = await connectedTic(deps, sockets);
    await sendFileToOwnerWhatsApp(tic, picture);
    await until(() => sockets[0]!.sent.length === 1);
    await upsert(sockets[0]!, [text('m3', 'again, but brighter')]);
    await until(() => asks.length === 1);
    expect(asks[0]!.text).not.toContain('images/fox.png');
  });
});
