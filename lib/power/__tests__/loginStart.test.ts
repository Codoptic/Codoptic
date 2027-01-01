import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchPath, loginAgentFile, loginStartLabel, pathToKeep, renderLauncher, renderLoginAgent } from '../loginStart';

const run = promisify(execFile);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'alwayson-login-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A fake app folder (built, with scripts/local-server.mjs) and a fake node. The fake node records its PATH and its arguments,
 * then exits with the given code, so the tests see what the launcher really passes on.
 */
function fakeApp(exitCode: number | string) {
  const root = path.join(dir, 'app');
  mkdirSync(path.join(root, '.next'), { recursive: true });
  writeFileSync(path.join(root, '.next', 'BUILD_ID'), 'test');
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'scripts', 'local-server.mjs'), '');
  const nodeDir = path.join(dir, 'node-bin');
  mkdirSync(nodeDir, { recursive: true });
  const node = path.join(nodeDir, 'node');
  const count = path.join(dir, 'starts.txt');
  const seen = path.join(dir, 'seen.txt');
  writeFileSync(node, `#!/bin/sh\necho "$PATH" > '${seen}'\necho "$@" >> '${seen}'\necho started >> '${count}'\nexit ${exitCode}\n`);
  chmodSync(node, 0o755);
  const script = path.join(dir, 'start.sh');
  const log = path.join(dir, 'launch.log');
  return { root, nodeDir, node, count, seen, script, log };
}

/** A port nothing listens on, so the launcher's "already open" check is false. Found by binding and letting go. */
async function freePort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Runs the launcher with an empty environment, as launchd does: only what the script sets itself. */
async function launch(app: ReturnType<typeof fakeApp>, port: number, { node = app.node, root = app.root, savedPath = `${app.nodeDir}:/opt/homebrew/bin` } = {}) {
  writeFileSync(app.script, renderLauncher({ root, node, port, log: app.log, path: savedPath }));
  try {
    await run('/bin/sh', [app.script], { env: { HOME: dir, CODOPTIC_RESTART_WAIT: '0' } as unknown as NodeJS.ProcessEnv, timeout: 20_000 });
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

  it('starts with the node on the PATH when an upgrade removed the one that was saved', async () => {
    const app = fakeApp(0);
    expect(await launch(app, await freePort(), { node: path.join(dir, 'Cellar', 'node', '24.1.0', 'bin', 'node') })).toBe(0);
    expect(starts(app)).toBe(1);
  });

  it('renders a plist that runs only the launcher, at login, and never keeps the app alive by itself', () => {
    const plist = renderLoginAgent({ label: 'com.codoptic.always-on.abc', script: '/x/a & "b".sh' });
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).not.toContain('KeepAlive');
    expect(plist).toContain('<string>/bin/sh</string><string>/x/a &amp; "b".sh</string>');
  });

  it('quotes paths with apostrophes in the launcher, so a folder name cannot run commands', () => {
    const script = renderLauncher({ root: "/Users/o'hara/app", node: '/usr/local/bin/node', port: 3000, log: '/tmp/x.log', path: '/usr/bin' });
    expect(script).toContain(`ROOT='/Users/o'\\''hara/app'`);
  });

  it('starts Codoptic the way npm start does: through scripts/local-server.mjs, on loopback and the given port', async () => {
    const app = fakeApp(0);
    expect(await launch(app, 3456)).toBe(0);
    expect(readFileSync(app.seen, 'utf8').split('\n')[1]).toBe(`${path.join(app.root, 'scripts', 'local-server.mjs')} start -H 127.0.0.1 -p 3456`);
  });

  it('runs with the saved PATH even from an empty environment, so npx, git and the rest are found', async () => {
    const app = fakeApp(0);
    await launch(app, await freePort(), { savedPath: `${app.nodeDir}:/opt/homebrew/bin` });
    const seenPath = readFileSync(app.seen, 'utf8').split('\n')[0] ?? '';
    expect(seenPath.split(':')).toEqual(expect.arrayContaining([app.nodeDir, '/opt/homebrew/bin', '/usr/bin', '/bin']));
    expect(seenPath).not.toContain('node_modules/.bin');
  });

  it('counts crashes in a row and gives up after three, rather than restarting for ever', async () => {
    const app = fakeApp(1);
    expect(await launch(app, await freePort())).toBe(1);
    expect(starts(app)).toBe(3);
    expect(readFileSync(app.log, 'utf8')).toContain('Not starting it again');
  });

  it('never restarts a stop by the person: Ctrl-C (130) or TERM (143) ends it at once', async () => {
    for (const code of [130, 143]) {
      const app = fakeApp(code);
      rmSync(app.count, { force: true });
      expect(await launch(app, await freePort())).toBe(0);
      expect(starts(app)).toBe(1);
    }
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
    expect(await launch(app, await freePort(), { root: path.join(dir, 'gone') })).toBe(66);
    expect(starts(app)).toBe(0);
    expect(readFileSync(app.log, 'utf8')).toContain('folder is missing');
  });

  it('stops with a note when node is not where it was', async () => {
    const app = fakeApp(0);
    expect(await launch(app, await freePort(), { node: path.join(dir, 'no-node'), savedPath: path.join(dir, 'empty') })).toBe(78);
    expect(readFileSync(app.log, 'utf8')).toContain('Node is missing');
  });

  it('stops when the app has not been built or its start script is gone, and starts nothing', async () => {
    const app = fakeApp(0);
    rmSync(path.join(app.root, '.next'), { recursive: true, force: true });
    expect(await launch(app, await freePort())).toBe(66);
    expect(starts(app)).toBe(0);
    const again = fakeApp(0);
    rmSync(path.join(again.root, 'scripts'), { recursive: true, force: true });
    expect(await launch(again, await freePort())).toBe(66);
    expect(starts(again)).toBe(0);
  });

  it('trims a log over 2 MB to its last 200 KB at each start, and leaves a small one alone', async () => {
    const app = fakeApp(0);
    writeFileSync(app.log, `${'a'.repeat(3 * 1024 * 1024)}LAST-LINE\n`);
    await launch(app, await freePort());
    const size = statSync(app.log).size;
    expect(size).toBeLessThanOrEqual(200 * 1024 + 4096);
    expect(size).toBeGreaterThan(100 * 1024);
    expect(readFileSync(app.log, 'utf8')).toContain('LAST-LINE');

    const small = fakeApp(0);
    writeFileSync(small.log, 'short\n');
    await launch(small, await freePort());
    expect(readFileSync(small.log, 'utf8').startsWith('short\n')).toBe(true);
  });
});

describe('the PATH saved for the login start', () => {
  it('puts the folder of node first, keeps the app entries, and drops the folders npm adds for one run', () => {
    const saved = launchPath(`/a/bin:/a/node_modules/.bin:/x/node-gyp-bin:/b/bin:/a/bin:`, '/node/bin');
    expect(saved).toBe('/node/bin:/a/bin:/b/bin');
  });

  it('keeps the saved PATH when a start brings a shorter one, or one without node', () => {
    const saved = '/node/bin:/opt/homebrew/bin:/usr/local/bin';
    expect(pathToKeep(saved, '/usr/bin:/bin', '/node/bin')).toBe(saved);
    expect(pathToKeep(saved, '/usr/bin:/bin:/opt/other', '/node/bin')).toBe(saved);
    expect(pathToKeep(saved, '/node/bin:/usr/local/bin:/opt/homebrew/bin:/extra', '/node/bin')).toBe('/node/bin:/usr/local/bin:/opt/homebrew/bin:/extra');
  });
});
