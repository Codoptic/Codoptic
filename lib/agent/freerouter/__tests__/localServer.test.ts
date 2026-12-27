import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answers, childEnvironment, keepLocalFreeRouter, localFreeRouter, stopLocalFreeRouter } from '../localServer';

let dir: string;
let port: number;
const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = server.address() as net.AddressInfo;
    server.close(() => resolve(free));
  });
});
/** A project that looks built, whose `next` answers on the port it is given and writes down how it was started. */
function project(): string {
  const folder = path.join(dir, 'free-router');
  mkdirSync(path.join(folder, 'node_modules/next/dist/bin'), { recursive: true });
  mkdirSync(path.join(folder, '.next'));
  writeFileSync(path.join(folder, '.next/BUILD_ID'), 'x');
  writeFileSync(path.join(folder, 'node_modules/next/dist/bin/next'), `
    require('fs').writeFileSync('started.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: Object.keys(process.env) }));
    require('http').createServer((q, r) => r.end('ok')).listen(Number(process.argv[6]), '127.0.0.1');`);
  return folder;
}
const up = (want: boolean) => vi.waitFor(async () => expect(await answers('127.0.0.1', port)).toBe(want), { timeout: 8_000, interval: 50 });

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'fr-local-')));
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(dir, 'state'));
  port = await freePort();
});
afterEach(async () => {
  stopLocalFreeRouter();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('FreeRouter on this Mac', () => {
  it('is started only for an address on this Mac with a port and a named project folder', () => {
    const at = (FREE_ROUTER_BASE_URL: string, FREE_ROUTER_PROJECT_DIR: string | undefined = '/p') => localFreeRouter({ FREE_ROUTER_BASE_URL, FREE_ROUTER_PROJECT_DIR });
    expect(at('http://127.0.0.1:3400/v1')).toEqual({ host: '127.0.0.1', port: 3400, folder: '/p' });
    for (const base of ['https://free-router.example/v1', 'http://0.0.0.0:3400/v1', 'http://10.0.0.4:3400/v1', 'http://127.0.0.1/v1', 'nonsense']) expect(at(base)).toBeNull();
    expect(at('http://127.0.0.1:3400/v1', '')).toBeNull();
    expect(at('http://127.0.0.1:3400/v1', 'relative')).toBeNull();
  });

  it('starts it in its folder on this Mac only, without Codoptic\'s keys, and stops it', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'not-for-the-child');
    const folder = project();
    expect(await keepLocalFreeRouter({ host: '127.0.0.1', port, folder })).toBeNull();
    await up(true);
    const started = JSON.parse(readFileSync(path.join(folder, 'started.json'), 'utf8')) as { args: string[]; cwd: string; env: string[] };
    expect(started.args).toEqual(['start', '-H', '127.0.0.1', '-p', String(port)]);
    expect(started.cwd).toBe(folder);
    expect(started.env).not.toContain('NVIDIA_API_KEY');
    expect(childEnvironment({ NODE_ENV: 'test', FREE_ROUTER_API_KEY: 'x', PATH: '/bin' })).toEqual({ NODE_ENV: 'production', PATH: '/bin' });
    stopLocalFreeRouter();
    await up(false);
  });

  it('uses one that already answers, and neither starts nor stops another', async () => {
    const folder = project();
    const other = net.createServer((socket) => socket.end()).listen(port, '127.0.0.1');
    await up(true);
    expect(await keepLocalFreeRouter({ host: '127.0.0.1', port, folder })).toBeNull();
    stopLocalFreeRouter();
    expect(await answers('127.0.0.1', port)).toBe(true);
    expect(() => readFileSync(path.join(folder, 'started.json'))).toThrow();
    await new Promise((resolve) => other.close(resolve));
  });

  it('says what is missing when the project is not built', async () => {
    expect(await keepLocalFreeRouter({ host: '127.0.0.1', port, folder: dir })).toContain('is not built');
  });
});
