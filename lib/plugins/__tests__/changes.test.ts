/** Every Plugins page action that answers says the page may have changed, so anything that kept a list of apps drops it. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from '../service';
import { pluginsVersion } from '../changes';

let dir = '';
let previous: string | undefined;
beforeEach(async () => {
  previous = process.env.CODOPTIC_STATE_DIR;
  dir = await mkdtemp(path.join(os.tmpdir(), 'plugins-changes-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

describe('the Plugins page changes', () => {
  it('moves the version on every action, a refused one too', async () => {
    const before = pluginsVersion();
    await act({ do: 'remove', id: 'nothing-here' });
    expect(pluginsVersion()).toBeGreaterThan(before);
  });
});
