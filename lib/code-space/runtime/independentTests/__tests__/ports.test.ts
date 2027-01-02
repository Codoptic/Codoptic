import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSeatbeltProfile, readOnlyShellAvailable } from '../../sandboxRuntime';
import { runProbe, withBench, type TestBench } from '../testBench';

// Every probe that started the project's server ended in "listen EPERM" on macOS, so no route could be checked (2 January 2027).

let root = '';
let sandbox: string | undefined;
let state: string | undefined;
beforeEach(async () => {
  sandbox = process.env.CODE_SPACE_SANDBOX;
  state = process.env.CODOPTIC_STATE_DIR;
  process.env.CODE_SPACE_SANDBOX = 'on';
  root = await mkdtemp(path.join(os.tmpdir(), 'ports-'));
  process.env.CODOPTIC_STATE_DIR = path.join(root, '.state');
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'app.js'), "import http from 'node:http';\nexport const app = http.createServer((req, res) => { res.statusCode = req.url === '/health' ? 200 : 404; res.end(`${req.method} ${req.url} from ${req.socket.remoteAddress}`); });\n");
});
afterEach(async () => {
  if (sandbox === undefined) delete process.env.CODE_SPACE_SANDBOX; else process.env.CODE_SPACE_SANDBOX = sandbox;
  if (state === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = state;
  await rm(root, { recursive: true, force: true });
});

const probe = (bench: TestBench, body: string) => withBench(root, bench, async () => (await runProbe(root, bench, 'P1', `import { show } from './codoptic-show.mjs';\n${body}`)).shown);

describe.skipIf(!readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' }))('a server inside a probe', () => {
  const node = { kind: 'node', home: '', folder: 'test', extension: '.test.js' } as TestBench;

  it('can be started and called, on a port of its choice or a free one', async () => {
    const shown = await probe(node, `import { it } from 'node:test';
import http from 'node:http';
import { app } from '../app.js';
it('p', async () => {
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const { port } = app.address();
  const second = http.createServer((_req, res) => res.end('second'));
  await new Promise((done) => second.listen({ port: 3000, host: 'localhost' }, done));
  await show(async () => {
    const health = await fetch('http://127.0.0.1:' + port + '/health');
    const old = await new Promise((done, fail) => http.get({ port, path: '/none' }, (res) => { res.resume(); done(res.statusCode); }).on('error', fail));
    return { health: health.status, text: await health.text(), old, second: await (await fetch('http://localhost:3000')).text() };
  });
  await new Promise((done) => { app.close(done); app.closeAllConnections(); });
  await new Promise((done) => { second.close(done); second.closeAllConnections(); });
});`);
    expect(JSON.parse(shown!)).toEqual({ health: 200, text: 'GET /health from 127.0.0.1', old: 404, second: 'second' });
  }, 60_000);

  it('works under vitest too', async () => {
    await mkdir(path.join(root, 'test'), { recursive: true });
    await symlink(path.resolve('node_modules'), path.join(root, 'node_modules'));
    const shown = await probe({ kind: 'vitest', home: '', folder: 'test', extension: '.test.js' } as TestBench, `import { it } from 'vitest';
import { app } from '../app.js';
it('p', async () => {
  await new Promise((done) => app.listen(0, () => done()));
  await show(async () => (await fetch('http://localhost:' + app.address().port + '/health')).status);
  app.close();
});`);
    expect(shown).toBe('200');
  }, 60_000);

  describe('beside something that really listens on this computer', () => {
    let real: Server;
    beforeEach(() => new Promise<void>((done) => { real = createServer((_req, res) => res.end('the real one')).listen(0, '127.0.0.1', () => done()); }));
    afterEach(() => new Promise((done) => { real.close(done); }));
    it('does not reach it', async () => {
      const shown = await probe(node, `import { it } from 'node:test';
import net from 'node:net';
it('p', async () => {
  await show(() => new Promise((done) => net.connect(${(real.address() as AddressInfo).port}, '127.0.0.1').on('connect', () => done('reached')).on('error', (error) => done(error.code))));
});`);
      expect(shown).toMatch(/^(ECONNREFUSED|EPERM)$/);
    }, 60_000);
  });
});

describe('the sandbox', () => {
  it('opens one folder of sockets, and only when the network is off', () => {
    const sockets = '/private/tmp/cs-abc';
    expect(buildSeatbeltProfile({ root: '/work/p', network: false, sockets })).toContain('(deny network*)(allow network-bind network-inbound (local unix-socket (subpath "/private/tmp/cs-abc")))');
    expect(buildSeatbeltProfile({ root: '/work/p', network: true, sockets })).not.toContain('unix-socket');
    expect(buildSeatbeltProfile({ root: '/work/p', network: false })).not.toContain('unix-socket');
  });
});
