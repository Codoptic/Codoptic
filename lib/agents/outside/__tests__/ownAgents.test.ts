// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOwnAgent, commandWords, ownAgents, ownProgram, removeOwnAgent } from '../ownAgents';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'own-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it('keeps an agent the person added until it is removed', async () => {
  expect(await addOwnAgent('My Agent!', '"/opt/my tools/agent" acp --x=1')).toMatchObject({ ok: true, agent: { id: 'own:my-agent' } });
  expect(await addOwnAgent('my agent', 'other')).toMatchObject({ ok: false });
  expect(ownProgram('own:my-agent')).toMatchObject({ name: 'My agent', programs: ['/opt/my tools/agent'], args: ['acp', '--x=1'] });
  expect(await removeOwnAgent('own:my-agent')).toBe(true);
  expect(await removeOwnAgent('own:my-agent')).toBe(false);
  expect(ownAgents()).toEqual([]);
});

it('refuses a name or a command with nothing in it', async () => {
  expect((await addOwnAgent('!!!', 'x')).ok).toBe(false);
  expect((await addOwnAgent('a', '   ')).ok).toBe(false);
});

it('splits a command as a shell would, and runs no shell features', () => {
  expect(commandWords(`a 'b c' "d \\"e\\"" f\\ g h"i j"k`)).toEqual(['a', 'b c', 'd "e"', 'f g', 'hi jk']);
  expect(commandWords('a; rm -rf $HOME | b')).toEqual(['a;', 'rm', '-rf', '$HOME', '|', 'b']);
});

describe('two agents added at the same moment', () => {
  it('keeps both', async () => {
    const before = ownAgents().length;
    await Promise.all([addOwnAgent('first one', 'node a.mjs'), addOwnAgent('second one', 'node b.mjs')]);
    expect(ownAgents()).toHaveLength(before + 2);
  });
});
