import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverFor, stopAllLspServers } from '../manager';
import { setLspServersForTests } from '../servers';

// QA LSP-2: a server that starts, answers initialize, then dies on the first file used to be restarted on every edit, each
// restart costing up to 15 s of waiting. A crash now backs the restarts off, so a broken server is tried a few times, not on
// every edit.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let root: string;
let log: string;
const saved = process.env.CODE_SPACE_LSP;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-crash-'));
  log = path.join(root, 'spawns.log');
  await writeFile(log, '');
  await writeFile(path.join(root, 'a.fake'), 'hello\n');
  process.env.CODE_SPACE_LSP = 'on';
  setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE], env: { FAKE_MODE: 'crash', FAKE_SPAWN_LOG: log } }]);
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  if (saved === undefined) delete process.env.CODE_SPACE_LSP;
  else process.env.CODE_SPACE_LSP = saved;
  await rm(root, { recursive: true, force: true });
});

const spawns = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).length;

describe('a language server that crashes after it starts', () => {
  it('is not started again on every edit', async () => {
    const file = path.join(root, 'a.fake');
    const first = await serverFor(root, file);
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;
    await first.client.syncAndDiagnose(file, 'hello\n', 'plaintext', { waitMs: 300 });
    for (let i = 0; i < 40 && first.client.isAlive(); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(first.client.isAlive()).toBe(false);
    for (let edit = 0; edit < 5; edit += 1) {
      const state = await serverFor(root, file);
      expect(state.status, `edit ${edit + 1}`).toBe('unavailable');
      if (state.status === 'unavailable') expect(state.reason).toMatch(/crash/i);
    }
    expect(await spawns()).toBe(1);
  }, 20_000);
});
