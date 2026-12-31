// @vitest-environment node
/**
 * The real runner script, run with a fake mflux (no model is loaded or downloaded). It checks the run token, refuses web pages
 * (an Origin header), picks a fresh seed for each ask, loads the model once even with two asks at the same moment, and exits
 * when its stdin closes.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.join(__dirname, '..', 'zimageRunner.py');
const FAKE = path.join(__dirname, 'fakeMflux');
const TOKEN = 'a-test-token-of-more-than-thirty-two-characters';
const folder = mkdtempSync(path.join(os.tmpdir(), 'zimage-run-'));
const MODEL = path.join(folder, 'model');
mkdirSync(MODEL);
let portCounter = 47_100 + Math.floor(Math.random() * 400);
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

function logOf(name: string): string {
  return path.join(folder, `${name}.log`);
}

async function start(name: string, env: Record<string, string> = {}, args?: string[]): Promise<{ url: string; child: ChildProcess; log: string }> {
  const port = portCounter++;
  const log = logOf(name);
  const child: ChildProcess = spawn('python3', [SCRIPT, '--host', '127.0.0.1', '--port', String(port), '--model-path', MODEL, ...(args ?? [])], {
    env: { PATH: process.env.PATH ?? '', PYTHONPATH: FAKE, FAKE_MFLUX_LOG: log, CODOPTIC_RUNNER_TOKEN: TOKEN, ...env } as unknown as NodeJS.ProcessEnv,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  children.push(child);
  let stderr = '';
  child.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    const ok = await fetch(`${url}/health`, { headers: { 'x-codoptic-token': TOKEN } }).then((r) => r.ok, () => false);
    if (ok) return { url, child, log };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`runner did not start: exit=${child.exitCode} ${stderr.slice(-400)}`);
}

const ask = (url: string, body: unknown, token: string | null = TOKEN, extra: Record<string, string> = {}) =>
  fetch(`${url}/v1/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-codoptic-token': token } : {}), ...extra },
    body: JSON.stringify(body),
  });

describe('the Z-Image runner script', () => {
  it('answers health and makes one PNG for one ask, loading the model from the folder given', async () => {
    const { url, log } = await start('one');
    const res = await ask(url, { prompt: 'a red fox', n: 1, size: '512x512' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ b64_json: string }>; seeds: number[] };
    expect(body.data).toHaveLength(1);
    expect(Buffer.from(body.data[0]!.b64_json, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(readFileSync(log, 'utf8')).toContain(`init model_path=${MODEL} quantize=None`);
  });

  it('refuses any request without the run token, and any request from a web page', async () => {
    const { url } = await start('auth');
    expect((await ask(url, { prompt: 'a fox' }, null)).status).toBe(401);
    expect((await ask(url, { prompt: 'a fox' }, 'wrong-token')).status).toBe(401);
    expect((await fetch(`${url}/health`)).status).toBe(401);
    expect((await ask(url, { prompt: 'a fox' }, TOKEN, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('picks a new seed for each ask with no seed, and uses a seed it is given', async () => {
    const { url } = await start('seed');
    const first = (await (await ask(url, { prompt: 'a fox', n: 1 })).json()) as { seeds: number[] };
    const second = (await (await ask(url, { prompt: 'a fox', n: 1 })).json()) as { seeds: number[] };
    expect(first.seeds[0]).not.toBe(second.seeds[0]);
    const fixed = (await (await ask(url, { prompt: 'a fox', n: 2, seed: 42 })).json()) as { seeds: number[] };
    expect(fixed.seeds).toEqual([42, 43]);
  });

  it('loads the model once even when two asks arrive together', async () => {
    const { url, log } = await start('twice', { FAKE_MFLUX_LOAD_SECONDS: '0.5' });
    await Promise.all([ask(url, { prompt: 'a fox' }), ask(url, { prompt: 'a cat' })]);
    const inits = readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('init '));
    expect(inits).toHaveLength(1);
  });

  it('makes a second and a third picture after the first, not only the first', async () => {
    const { url, log } = await start('again');
    for (const prompt of ['one', 'two', 'three']) expect((await ask(url, { prompt, n: 1, size: '1360x768', seed: 5 })).status).toBe(200);
    expect(readFileSync(log, 'utf8').match(/size=1360x768/g)).toHaveLength(3);
  });

  it('exits when its stdin closes, so Codoptic stopping or crashing does not leave the model running', async () => {
    const { child } = await start('pipe');
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    child.stdin?.end();
    const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 5_000))]);
    expect(code).not.toBe('timeout');
  });

  it('refuses to start without a token, to listen on any address but this Mac, or without the model folder', async () => {
    const noToken = spawn('python3', [SCRIPT, '--host', '127.0.0.1', '--port', String(portCounter++), '--model-path', MODEL], { env: { PATH: process.env.PATH ?? '', PYTHONPATH: FAKE } as unknown as NodeJS.ProcessEnv, stdio: 'ignore' });
    expect(await new Promise((resolve) => noToken.on('exit', (c) => resolve(c)))).not.toBe(0);
    const anyAddress = spawn('python3', [SCRIPT, '--host', '0.0.0.0', '--port', String(portCounter++), '--model-path', MODEL], { env: { PATH: process.env.PATH ?? '', PYTHONPATH: FAKE, CODOPTIC_RUNNER_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv, stdio: 'ignore' });
    expect(await new Promise((resolve) => anyAddress.on('exit', (c) => resolve(c)))).not.toBe(0);
    const noModel = spawn('python3', [SCRIPT, '--host', '127.0.0.1', '--port', String(portCounter++), '--model-path', path.join(folder, 'missing')], { env: { PATH: process.env.PATH ?? '', PYTHONPATH: FAKE, CODOPTIC_RUNNER_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv, stdio: 'ignore' });
    expect(await new Promise((resolve) => noModel.on('exit', (c) => resolve(c)))).not.toBe(0);
  });
});
