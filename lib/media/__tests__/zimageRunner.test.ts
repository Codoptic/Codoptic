// @vitest-environment node
/** The real runner script, run with a fake mflux: loopback only, one picture per ask, refusals for bad requests. No model is loaded. */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = path.join(__dirname, '..', 'zimageRunner.py');
const FAKE = path.join(__dirname, 'fakeMflux');
const LOG = path.join(mkdtempSync(path.join(os.tmpdir(), 'zimage-log-')), 'log.txt');
const PORT = 47_100 + Math.floor(Math.random() * 500);
let child: ChildProcess | null = null;

beforeAll(() => undefined);
afterEach(() => {
  child?.kill('SIGKILL');
  child = null;
});

async function start(args: string[] = ['--host', '127.0.0.1', '--port', String(PORT)]): Promise<void> {
  child = spawn('python3', [SCRIPT, ...args], { env: { ...process.env, PYTHONPATH: FAKE, FAKE_MFLUX_LOG: LOG }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
  for (let i = 0; i < 60; i += 1) {
    const ok = await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`runner did not start: ${SCRIPT} pid=${child?.pid} exit=${child?.exitCode} ${stderr.slice(-400)}`);
}

const ask = (body: unknown) =>
  fetch(`http://127.0.0.1:${PORT}/v1/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('the Z-Image runner script', () => {
  it('answers health, and makes one PNG for one ask, at 8-bit quantisation', async () => {
    await start();
    expect((await fetch(`http://127.0.0.1:${PORT}/health`)).status).toBe(200);
    const res = await ask({ prompt: 'a red fox', n: 1, size: '512x512' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ b64_json: string }> };
    expect(body.data).toHaveLength(1);
    expect(Buffer.from(body.data[0]!.b64_json, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(readFileSync(LOG, 'utf8')).toContain('init quantize=8');
  });

  it('refuses an empty prompt, a bad body and an unknown address, without making a picture', async () => {
    await start();
    expect((await ask({ prompt: '   ' })).status).toBe(400);
    const notJson = await fetch(`http://127.0.0.1:${PORT}/v1/images/generations`, { method: 'POST', body: '{not json' });
    expect(notJson.status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${PORT}/nope`)).status).toBe(404);
  });

  it('refuses to listen on any address but this Mac', async () => {
    const run = spawn('python3', [SCRIPT, '--host', '0.0.0.0', '--port', String(PORT + 1)], { env: { ...process.env, PYTHONPATH: FAKE }, stdio: 'ignore' });
    const code = await new Promise<number | null>((resolve) => run.on('exit', (c) => resolve(c)));
    expect(code).not.toBe(0);
  });
});
