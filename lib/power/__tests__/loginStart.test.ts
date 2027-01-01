import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loginAgentFile, loginStartLabel, renderLauncher, renderLoginAgent } from '../loginStart';

const run = promisify(execFile);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'alwayson-login-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake app folder (built, with a `next` file) and a fake node that records each start and exits with a given code. */
function fakeApp(exitCode: number | string) {
  const root = path.join(dir, 'app');
  mkdirSync(path.join(root, '.next'), { recursive: true });
  writeFileSync(path.join(root, '.next', 'BUILD_ID'), 'test');
  mkdirSync(path.join(root, 'node_modules', 'next', 'dist', 'bin'), { recursive: true });
  writeFileSync(path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), '');
  const node = path.join(dir, 'fake-node');
  const count = path.join(dir, 'starts.txt');
  writeFileSync(node, `#!/bin/sh\necho started >> '${count}'\nexit ${exitCode}\n`);
  chmodSync(node, 0o755);
  const script = path.join(dir, 'start.sh');
  const log = path.join(dir, 'launch.log');
  return { root, node, count, script, log };
}

/** A port nothing listens on, so the launcher's "already open" check is false. Found by binding and letting go. */
async function freePort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function launch(app: ReturnType<typeof fakeApp>, port: number, nodePath = app.node, root = app.root) {
  writeFileSync(app.script, renderLauncher({ root, node: nodePath, port, log: app.log }));
  try {
    await run('/bin/sh', [app.script], { env: { ...process.env, CODOPTIC_RESTART_WAIT: '0' }, timeout: 20_000 });
    return 0;
  } catch (error) {
    return (error as { code: number }).code;
  }
}

const starts = (app: ReturnType<typeof fakeApp>) => (existsSync(app.count) ? readFileSync(app.count, 'utf8').trim().split('\n').length : 0);

describe('the login start agent for this copy', () => {
  it('gives each copy its own label and file, from the folder it runs in', () => {
    const a = loginStartLabel('/Users/example/codoptic');
    expect(a).toMatch(/^com\.codoptic\.always-on\.[0-9a-f]{10}$/);
    expect(loginStartLabel('/Users/example/codoptic-tk/w12')).not.toBe(a);
    expect(loginAgentFile('/Users/example', a)).toBe(`/Users/example/Library/LaunchAgents/${a}.plist`);
  });

  it('renders a plist that runs only the launcher, at login, and never keeps the app alive by itself', () => {
    const plist = renderLoginAgent({ label: 'com.codoptic.always-on.abc', script: '/x/a & "b".sh' });
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).not.toContain('KeepAlive');
    expect(plist).toContain('<string>/bin/sh</string><string>/x/a &amp; "b".sh</string>');
  });

  it('quotes paths with apostrophes in the launcher, so a folder name cannot run commands', () => {
    const script = renderLauncher({ root: "/Users/o'hara/app", node: '/usr/local/bin/node', port: 3000, log: '/tmp/x.log' });
    expect(script).toContain(`ROOT='/Users/o'\\''hara/app'`);
  });

  it('starts Codoptic once and ends quietly on a clean stop', async () => {
    const app = fakeApp(0);
    expect(await launch(app, await freePort())).toBe(0);
    expect(starts(app)).toBe(1);
  });

  it('counts crashes in a row and gives up after three, rather than restarting for ever', async () => {
    const app = fakeApp(1);
    expect(await launch(app, await freePort())).toBe(1);
    expect(starts(app)).toBe(3);
    expect(readFileSync(app.log, 'utf8')).toContain('Not starting it again');
  });

  it('treats Ctrl-C (130) as the person stopping it, not as a crash', async () => {
    const app = fakeApp(130);
    expect(await launch(app, await freePort())).toBe(0);
    expect(starts(app)).toBe(1);
  });

  it('does nothing when Codoptic is already open on its port', async () => {
    const app = fakeApp(0);
    const server = createHttpServer((_request, response) => response.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await launch(app, port)).toBe(0);
      expect(starts(app)).toBe(0);
      expect(readFileSync(app.log, 'utf8')).toContain('already open');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('stops with a plain note when the folder has moved, and starts nothing', async () => {
    const app = fakeApp(0);
    expect(await launch(app, await freePort(), app.node, path.join(dir, 'gone'))).toBe(66);
    expect(starts(app)).toBe(0);
    expect(readFileSync(app.log, 'utf8')).toContain('folder is missing');
  });

  it('stops with a note when node is not where it was', async () => {
    const app = fakeApp(0);
    expect(await launch(app, await freePort(), path.join(dir, 'no-node'))).toBe(78);
    expect(readFileSync(app.log, 'utf8')).toContain('Node is missing');
  });

  it('stops when the app has not been built, and starts nothing', async () => {
    const app = fakeApp(0);
    rmSync(path.join(app.root, '.next'), { recursive: true, force: true });
    expect(await launch(app, await freePort())).toBe(66);
    expect(starts(app)).toBe(0);
  });
});
