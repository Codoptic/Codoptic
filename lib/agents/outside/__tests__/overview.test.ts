// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let asked = 0;
let version = '1';
let slow: Promise<void> | null = null;
vi.mock('../registry', () => ({
  outsideAgent: async (id: string) => ({
    id, name: id,
    status: async () => {
      asked += 1;
      await slow;
      return { installed: true, signedIn: true, version };
    },
    models: async () => [], allowance: async () => null, open: async () => { throw new Error('not here'); },
  }),
}));
const { agentsAfter, agentsView } = await import('../overview');
const { OUTSIDE_AGENTS } = await import('../types');

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'views-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('waits for the first answer, then shows the last one at once while it asks again', async () => {
  const now = Date.now();
  expect((await agentsView(false, now))[0]?.version).toBe('1');
  expect(asked).toBe(OUTSIDE_AGENTS.length);
  await agentsView(false, now + 1_000);
  expect(asked).toBe(OUTSIDE_AGENTS.length);
  let answer = () => {};
  slow = new Promise((resolve) => { answer = resolve; });
  version = '2';
  const later = now + 10 * 60_000;
  expect((await agentsView(false, later))[0]?.version).toBe('1');
  // Asked once, however many pages want it.
  await agentsView(false, later);
  await vi.waitFor(() => expect(asked).toBe(2 * OUTSIDE_AGENTS.length));
  answer();
  await vi.waitFor(async () => expect((await agentsView(false, later))[0]?.version).toBe('2'));
});

it('waits for a new answer when it is asked to look again', async () => {
  version = '3';
  expect((await agentsView(true))[0]?.version).toBe('3');
});

it('asks only the agent that was added, and none when one is removed', async () => {
  await agentsView(true);
  const before = asked;
  const added = await agentsAfter({ added: 'own:mine' });
  expect(added.at(-1)?.id).toBe('own:mine');
  expect(added).toHaveLength(OUTSIDE_AGENTS.length + 1);
  expect(asked).toBe(before + 1);
  expect((await agentsAfter({ removed: 'own:mine' })).some((item) => item.id === 'own:mine')).toBe(false);
  expect(asked).toBe(before + 1);
});
