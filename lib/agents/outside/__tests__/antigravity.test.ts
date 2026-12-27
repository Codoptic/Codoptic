// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { antigravityAgent, accessArgs, readAllowance } from '../antigravity';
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
const given = argv[argv.indexOf('--conversation') + 1];
const id = argv.includes('--conversation') ? given : 'conv-1';
let step = 0;
emit({ event: 'init', conversation_id: id, init: { tools: [] } });
const update = (value) => emit({ event: 'step_update', step_update: { conversation_id: id, ...value } });
const says = (text, more = {}) => update({ step_index: step, state: 'ACTIVE', step_type: 'agent_response', text_delta: text, ...more });
const done = (response, more = {}) => emit({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response, usage: { input_tokens: 99, output_tokens: 99 }, ...more } });
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.event !== 'user' || !msg.message) { done('', { status: 'ERROR', error: 'stream input message is missing the "event" field' }); return; }
  const text = msg.message.content;
  log({ message: text });
  step += 1;
  if (text === 'basic') {
    says('Hello '); says('there');
    update({ step_index: step, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 12, output_tokens: 7, cache_read_tokens: 3 } });
    step += 1;
    const tool = { step_index: step, step_type: 'tool', tool_name: 'read_file' };
    update({ ...tool, state: 'ACTIVE', tool_info: { name: 'read_file', parameters: { Path: 'a.txt' } } });
    update({ ...tool, state: 'DONE', tool_info: { name: 'read_file', parameters: { Path: 'a.txt' }, output: 'file body' } });
    done('Hello there');
  } else if (text === 'long') {
    says('working');
    setTimeout(() => done('finished'), 300);
  } else if (text === 'hang') {
    says('start');
  } else if (text === 'crash') {
    says('partial');
    process.stderr.write('warning: something else\\nerror: out of luck\\n', () => process.exit(3));
  } else if (text === 'junk') {
    process.stdout.write('not json at all\\n');
    emit({ event: 'weird', foo: 1 });
    emit({ event: 'step_update' });
    update({ step_type: 'agent_response' });
    says('from a helper', { conversation_id: 'another' });
    done('ok');
  } else if (text === 'error') {
    done('', { status: 'ERROR', error: 'The model is not available' });
  } else {
    says('echo: ' + text);
    done('echo: ' + text);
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
      { type: 'text', text: 'Hello ', newMessage: true },
      { type: 'text', text: 'there' },
      { type: 'usage', usage: { inputTokens: 15, outputTokens: 7, cachedTokens: 3 } },
      { type: 'tool_start', id: 'step-2', tool: 'read_file', input: { Path: 'a.txt' } },
      { type: 'tool_end', id: 'step-2', output: 'file body', failed: false },
    ]);
    expect(signals.filter((signal) => signal.type === 'usage')).toHaveLength(1);
  });

  it('reads what is left of the allowance, and nothing from an answer it does not know', () => {
    const text = JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.98, reset_time: '2027-01-03T11:51:51Z' }] }] } } });
    expect(readAllowance(text, 5)).toEqual({ windows: [{ name: 'Week', usedPercent: 2, resetsAt: Date.parse('2027-01-03T11:51:51Z') }], readAt: 5 });
    expect(readAllowance('{}', 5)).toBeNull();
    expect(readAllowance('not json', 5)).toBeNull();
  });

  it('resumes the named conversation and says so at once', async () => {
    const { session, signals } = await open({ resume: 'conv-9' });
    expect(signals).toEqual([{ type: 'session', id: 'conv-9' }]);
    await session.send('echo me');
    const launch = (await logged()).find((entry) => Array.isArray(entry.argv));
    expect(launch?.argv).toEqual(expect.arrayContaining(['--conversation', 'conv-9']));
  });

  it('leaves a message sent during a turn to the caller, for when the turn is over', async () => {
    const { session } = await open();
    const first = session.send('long');
    await expect(session.steer('next one')).resolves.toBe('next');
    await expect(first).resolves.toEqual({ end: 'done', text: 'finished' });
    await expect(session.send('next one')).resolves.toMatchObject({ end: 'done', text: 'echo: next one' });
  });

  it('refuses a second send while a turn runs', async () => {
    const { session } = await open();
    const running = session.send('hang');
    await expect(session.send('again')).rejects.toThrow('already running');
    await session.interrupt();
    await expect(running).resolves.toMatchObject({ end: 'stopped' });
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


  it('ends a turn as failed when the program exits in the middle of it', async () => {
    const { session, signals } = await open();
    const turn = await session.send('crash');
    expect(turn.end).toBe('failed');
    expect(turn.text).toMatch(/^Antigravity stopped/);
    expect(turn.text).toContain('error: out of luck');
    expect(signals).toContainEqual({ type: 'text', text: 'partial', newMessage: true });
  });

  it('ends a turn as failed with the reason the program gives', async () => {
    const { session } = await open();
    expect(await session.send('error')).toEqual({ end: 'failed', text: 'The model is not available', cause: 'other' });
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

  it('runs two sessions at once', async () => {
    const [one, two] = [await open(), await open()];
    const both = await Promise.all([one.session.send('long'), two.session.send('basic')]);
    expect(both.map((turn) => turn.text)).toEqual(['finished', 'Hello there']);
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

  it('says nothing of the allowance when the program does not', async () => {
    expect(await agent().allowance()).toBeNull();
  });
});
