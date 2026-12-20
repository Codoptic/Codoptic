import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverFor, stopAllLspServers } from '../manager';
import { setLspServersForTests } from '../servers';

// QA pass 3 X3: a server that fails to start (exits before it answers initialize) was tried again every 5 minutes with no end,
// each try waiting up to 15 s. Three failed starts in a row turn it off until Codoptic restarts, and the reason says so.

let root: string;
let log: string;
const saved = process.env.CODE_SPACE_LSP;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-startfail-'));
  log = path.join(root, 'starts.log');
  await writeFile(log, '');
  await writeFile(path.join(root, 'a.fake'), 'hello\n');
  process.env.CODE_SPACE_LSP = 'on';
  setLspServersForTests([
    {
      id: 'fake',
      label: 'Fake',
      extensions: ['.fake'],
      languageIds: { '.fake': 'plaintext' },
      command: process.execPath,
      args: ['-e', `require('fs').appendFileSync(${JSON.stringify(log)}, 'x\\n'); process.exit(1);`],
    },
  ]);
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  if (saved === undefined) delete process.env.CODE_SPACE_LSP;
  else process.env.CODE_SPACE_LSP = saved;
  await rm(root, { recursive: true, force: true });
});

const starts = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).length;

describe('a language server that never starts', () => {
  it('is tried three times, then turned off with a reason, and not tried again however long it waits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const file = path.join(root, 'a.fake');
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const state = await serverFor(root, file);
        expect(state.status, `attempt ${attempt}`).toBe('unavailable');
        vi.setSystemTime(Date.now() + 10 * 60_000);
      }
      expect(await starts()).toBe(3);
      for (let later = 0; later < 4; later += 1) {
        vi.setSystemTime(Date.now() + 6 * 60 * 60_000);
        const state = await serverFor(root, file);
        expect(state.status).toBe('unavailable');
        if (state.status === 'unavailable') expect(state.reason).toMatch(/failed to start 3 times.*until Codoptic restarts/i);
      }
      expect(await starts()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  it('a start that fails once and then works is not counted against it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const file = path.join(root, 'a.fake');
      expect((await serverFor(root, file)).status).toBe('unavailable');
      vi.setSystemTime(Date.now() + 10 * 60_000);
      setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs')], env: { FAKE_SPAWN_LOG: log } }]);
      expect((await serverFor(root, file)).status).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);
});
