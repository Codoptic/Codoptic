/**
 * The throwaway Tic a try runs in (item 7 of the closing list): unique name, so two tries at once both run; hidden from
 * the person's list while it runs; swept at the next try when a crash left it behind. Fake model only.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExampleThroughLoop } from '../agents/tryRun';
import { isVisibleTic } from '../agents/tryRun';
import { scripted, turn } from './adversary-harness';
import { listTics, saveTic } from '../store';

describe('the throwaway Tic a try runs in', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-tryrun-'));
    process.env.CODOPTIC_STATE_DIR = folder;
    await saveTic({ name: 'Keeper', colour: 'blue', about: '' });
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('two tries at the same time both run, with no name clash', async () => {
    const a = scripted([turn('First done.')]).model;
    const b = scripted([turn('Second done.')]).model;
    const [one, two] = await Promise.all([
      runExampleThroughLoop({ instruction: 'Example one', tools: [], model: a, private: false }),
      runExampleThroughLoop({ instruction: 'Example two', tools: [], model: b, private: false }),
    ]);
    expect(one).toBe('First done.');
    expect(two).toBe('Second done.');
  });

  it('the throwaway Tic is hidden from the list while it runs, and gone after', async () => {
    let seen: { listed: boolean; hidden: boolean } | null = null;
    const model = scripted([turn('Looked.')]).model;
    const watching = (async (...args: Parameters<typeof model>) => {
      const all = await listTics();
      const sandbox = all.find((tic) => tic.name.startsWith('Try run'));
      seen = { listed: Boolean(sandbox), hidden: sandbox ? !isVisibleTic(sandbox) : false };
      return model(...args);
    }) as typeof model;
    await runExampleThroughLoop({ instruction: 'Watch me', tools: [], model: watching, private: false });
    expect(seen).toEqual({ listed: true, hidden: true });
    expect((await listTics()).some((tic) => tic.name.startsWith('Try run'))).toBe(false);
  });

  it('a throwaway Tic left behind by a crash is swept at the next try and never shown', async () => {
    await saveTic({ name: 'Try run left-behind', colour: 'blue', about: '', temporary: true });
    expect((await listTics()).some((tic) => tic.name === 'Try run left-behind')).toBe(true);
    await runExampleThroughLoop({ instruction: 'Next try', tools: [], model: scripted([turn('Fine.')]).model, private: false });
    expect((await listTics()).some((tic) => tic.name === 'Try run left-behind')).toBe(false);
    expect((await listTics()).find((tic) => tic.name === 'Keeper')).toBeTruthy();
  });
});
