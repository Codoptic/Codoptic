// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { antigravityAgent, accessArgs, sumUsage, usageOf } from '../antigravity';
import type { OutsideAccess, OutsideSession, OutsideSignal, OutsideTurn } from '../types';

/** A stand-in for `agy`: prints the lines the adapter reads, and logs what it was sent to a file. */
const FAKE_AGY = `
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
const log = (entry) => appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + '\\n');
const emit = (value) => process.stdout.write((typeof value === 'string' ? value : JSON.stringify(value)) + '\\n');
const argv = process.argv.slice(2);
if (argv.includes('--version')) { emit('1.6.4'); process.exit(0); }
if (argv[0] === 'login') process.exit(Number(process.env.FAKE_SIGNED_OUT ? 1 : 0));
if (argv[0] === 'models') { emit('Fetching available models...'); emit('gemini-helium-high\\tGemini Helium (High)'); process.exit(0); }
if (argv[0] === 'usage') { emit(process.env.FAKE_USAGE ?? '{}'); process.exit(0); }
log({ argv, keys: Object.keys(process.env).filter((name) => /KEY/.test(name)) });
let askOpen = false;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'permission_response') { askOpen = false; log({ reply: msg }); emit({ type: 'result', result: 'answered' }); return; }
  const text = msg.message?.content?.[0]?.text ?? '';
  log({ message: text });
  if (text === 'basic') {
    emit({ type: 'system', conversation_id: 'conv-1' });
    emit({ type: 'text', text: 'Hello ' });
    emit({ type: 'text', text: 'there' });
    emit({ type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.txt' } });
    emit({ type: 'tool_result', tool_use_id: 't1', content: 'file body' });
    emit({ type: 'assistant', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 10, output_tokens: 4 } } });
    emit({ type: 'assistant', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 10, output_tokens: 4 } } });
    emit({ type: 'result', result: 'Hello there', usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 3 } });
  } else if (text === 'long') {
    emit({ type: 'text', text: 'working' });
    setTimeout(() => emit({ type: 'result', result: 'finished' }), 300);
  } else if (text === 'hang') {
    emit({ type: 'text', text: 'start' });
  } else if (text === 'ask') {
    askOpen = true;
    emit({ type: 'permission_request', id: 'p1', title: 'Run command', command: 'rm -rf build' });
  } else if (text === 'crash') {
    emit({ type: 'text', text: 'partial' });
    process.exit(3);
  } else if (text === 'junk') {
    process.stdout.write('not json at all\\n');
    emit({ type: 'weird', foo: 1 });
    emit({ type: 'text' });
    emit({ type: 'tool_result', unexpected: true });
    emit({ type: 'result', result: 'ok' });
  } else if (text === 'auth') {
    emit({ type: 'error', error: { status: 401, message: 'Sign in again' } });
  } else {
    emit({ type: 'text', text: 'echo: ' + text });
    emit({ type: 'result', result: 'echo: ' + text });
  }
});
`;

let dir: string;
let logFile: string;
const sessions: OutsideSession[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'antigravity-'));
  logFile = path.join(dir, 'log.jsonl');
  await writeFile(logFile, '');
  const file = path.join(dir, 'agy.mjs');
  await writeFile(file, FAKE_AGY);
  vi.stubEnv('FAKE_LOG', logFile);
});

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const agent = () => antigravityAgent({ command: process.execPath, lead: [path.join(dir, 'agy.mjs')] });

async function logged(): Promise<Array<Record<string, unknown>>> {
  return (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function open(extra: { access?: OutsideAccess; readOnly?: boolean; resume?: string; signal?: AbortSignal } = {}) {
  const signals: OutsideSignal[] = [];
  const session = await agent().open({ cwd: dir, access: 'guarded', ...extra, onSignal: (signal) => signals.push(signal) });
  sessions.push(session);
  return { session, signals };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the Antigravity adapter', () => {
  it('reads a turn with text, a tool and usage, and sends one usage record for the reply', async () => {
    const { session, signals } = await open({ access: 'full' });
    const turn = await session.send('basic');
    expect(turn).toEqual({ end: 'done', text: 'Hello there' });
    expect(signals).toEqual([
      { type: 'session', id: 'conv-1' },
      { type: 'text', text: 'Hello ' },
      { type: 'text', text: 'there' },
      { type: 'tool_start', id: 't1', tool: 'read_file', input: { path: 'a.txt' } },
      { type: 'tool_end', id: 't1', output: 'file body', failed: false },
      { type: 'usage', usage: { inputTokens: 12, outputTokens: 7, cachedTokens: 3 } },
    ]);
    expect(signals.filter((signal) => signal.type === 'usage')).toHaveLength(1);
  });

  it('counts a message seen twice once, and keeps usage out of the signals when none is given', () => {
    expect(usageOf({ type: 'x' })).toBeUndefined();
    expect(usageOf({ usage: { input_tokens: 1 }, message_id: 'a' })).toEqual({ usage: { inputTokens: 1 }, key: 'a' });
    expect(sumUsage([{ inputTokens: 4, outputTokens: 1 }, { inputTokens: 6 }])).toEqual({ inputTokens: 10, outputTokens: 1 });
    expect(sumUsage([])).toBeUndefined();
  });

  it('resumes the named conversation and says so at once', async () => {
    const { session, signals } = await open({ resume: 'conv-9' });
    expect(signals).toEqual([{ type: 'session', id: 'conv-9' }]);
    await session.send('echo me');
    const launch = (await logged()).find((entry) => Array.isArray(entry.argv));
    expect(launch?.argv).toEqual(expect.arrayContaining(['--conversation', 'conv-9']));
  });

  it('holds a message sent during a turn and runs it after that turn ends', async () => {
    const { session, signals } = await open();
    const first = session.send('long');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'text')).toBe(true));
    await expect(session.steer('next one')).resolves.toBe('next');
    await expect(first).resolves.toEqual({ end: 'done', text: 'finished' });
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'text' && signal.text === 'echo: next one')).toBe(true));
  });

  it('refuses a second send while a turn runs, and a steer when nothing runs', async () => {
    const { session } = await open();
    const running = session.send('hang');
    await expect(session.send('again')).rejects.toThrow('already running');
    await session.interrupt();
    await expect(running).resolves.toMatchObject({ end: 'stopped' });
    await expect(session.steer('late')).rejects.toThrow('Nothing is running');
  });

  it('stops a turn on interrupt, and the process goes with it', async () => {
    const { session } = await open();
    const running = session.send('hang');
    await vi.waitFor(async () => expect((await logged()).some((entry) => entry.message === 'hang')).toBe(true));
    const pid = (await logged()).find((entry) => typeof entry.pid === 'number')?.pid as number;
    await session.interrupt();
    await expect(running).resolves.toEqual({ end: 'stopped', text: 'start' });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    // The conversation goes on with a new process on the next send.
    await expect(session.send('basic')).resolves.toMatchObject({ end: 'done' });
  });

  it('stops a turn when the abort signal fires', async () => {
    const controller = new AbortController();
    const { session } = await open({ signal: controller.signal });
    const running = session.send('hang');
    await vi.waitFor(async () => expect((await logged()).some((entry) => entry.message === 'hang')).toBe(true));
    controller.abort();
    await expect(running).resolves.toMatchObject({ end: 'stopped' });
  });

  it('passes an allowed permission request on, and a refused one as a refusal', async () => {
    const allowed = await open();
    const first = allowed.session.send('ask');
    await vi.waitFor(() => expect(allowed.signals.some((signal) => signal.type === 'ask')).toBe(true));
    expect(allowed.signals.find((signal) => signal.type === 'ask')).toEqual({ type: 'ask', ask: { id: 'p1', kind: 'permission', title: 'Run command', detail: 'rm -rf build' } });
    await allowed.session.answer('p1', { allow: true });
    await expect(first).resolves.toEqual({ end: 'done', text: 'answered' });
    await allowed.session.close();

    const refused = await open();
    const second = refused.session.send('ask');
    await vi.waitFor(() => expect(refused.signals.some((signal) => signal.type === 'ask')).toBe(true));
    await refused.session.answer('p1', { allow: false });
    await expect(second).resolves.toMatchObject({ end: 'done' });
    const replies = (await logged()).filter((entry) => entry.reply).map((entry) => entry.reply as Record<string, unknown>);
    expect(replies.map((reply) => reply.allow)).toEqual([true, false]);
    await expect(refused.session.answer('nope', { allow: true })).rejects.toThrow('No open question');
  });

  it('ends a turn as failed when the program exits in the middle of it', async () => {
    const { session, signals } = await open();
    const turn = await session.send('crash');
    expect(turn.end).toBe('failed');
    expect(turn.text).toMatch(/^Antigravity stopped/);
    expect(signals).toContainEqual({ type: 'text', text: 'partial' });
  });

  it('reads a signed-out error from its structured status and names the cause', async () => {
    const { session } = await open();
    const turn: OutsideTurn = await session.send('auth');
    expect(turn).toEqual({ end: 'failed', text: 'Sign in again', cause: 'signed_out' });
  });

  it('ignores lines it does not know and never throws on them', async () => {
    const { session } = await open();
    await expect(session.send('junk')).resolves.toEqual({ end: 'done', text: 'ok' });
  });

  it('gives the exact flags for full, guarded and read only', async () => {
    expect(accessArgs('full')).toEqual(['--dangerously-skip-permissions']);
    expect(accessArgs('guarded')).toEqual(['--mode', 'auto', '--sandbox']);
    expect(accessArgs('full', true)).toEqual(['--mode', 'plan']);
    for (const [access, readOnly, expected] of [
      ['full', false, ['--dangerously-skip-permissions']],
      ['guarded', false, ['--mode', 'auto', '--sandbox']],
      ['guarded', true, ['--mode', 'plan']],
    ] as const) {
      const { session } = await open({ access, readOnly });
      await session.send('basic');
      await session.close();
      const launches = (await logged()).filter((entry) => Array.isArray(entry.argv));
      const argv = launches[launches.length - 1]?.argv as string[];
      expect(argv).toEqual(expect.arrayContaining([...expected]));
      expect(argv).toEqual(expect.arrayContaining(['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json']));
      if (readOnly) expect(argv).not.toContain('--dangerously-skip-permissions');
    }
  });

  it('starts with no key from the environment', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-real');
    const { session } = await open();
    await session.send('basic');
    const launch = (await logged()).find((entry) => Array.isArray(entry.argv));
    expect(launch?.keys).not.toContain('OPENAI_API_KEY');
  });

  it('allows one live session per profile, and frees it on close', async () => {
    const first = await open();
    await expect(agent().open({ cwd: dir, access: 'guarded', onSignal: () => undefined })).rejects.toThrow('already running on this profile');
    await first.session.close();
    sessions.splice(sessions.indexOf(first.session), 1);
    const second = await open();
    expect(second.session).toBeDefined();
  });

  it('closes a session once, ends its process, and a second close does nothing', async () => {
    const { session } = await open();
    const running = session.send('hang');
    await vi.waitFor(async () => expect((await logged()).some((entry) => entry.message === 'hang')).toBe(true));
    const pid = (await logged()).find((entry) => typeof entry.pid === 'number')?.pid as number;
    await session.close();
    await session.close();
    await expect(running).resolves.toMatchObject({ end: 'stopped' });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
  });

  it('reports signed out, the version, and models from its own commands', async () => {
    vi.stubEnv('FAKE_SIGNED_OUT', '1');
    const status = await agent().status();
    expect(status).toMatchObject({ installed: true, version: '1.6.4', signedIn: false, signInCommand: 'agy login' });
    expect(status.problem).toMatch(/Not signed in/);
    expect(await agent().models()).toEqual([{ id: 'gemini-helium-high', name: 'Gemini Helium (High)' }]);
  });

  it('reports signed in when its check says so, and null when there is no way to tell', async () => {
    expect((await agent().status()).signedIn).toBe(true);
    // A program that cannot even answer its version gives no sign-in answer, though it exits 1.
    const broken = antigravityAgent({ command: process.execPath, lead: [path.join(dir, 'missing.mjs')] });
    expect((await broken.status()).signedIn).toBeNull();
  });

  it('reads no allowance, and never calls the usage command, which runs a turn', async () => {
    expect(await agent().allowance()).toBeNull();
    expect((await logged()).some((entry) => Array.isArray(entry.argv) && entry.argv.includes('usage'))).toBe(false);
  });
});
