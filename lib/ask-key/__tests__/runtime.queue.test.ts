import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AskKeyError, setAskKey } from '../runtime';
import { readAskKeySettings } from '../settings';

// Counts how many builds run at the same time. The build is refused on purpose, so no helper is ever opened.
const probe = vi.hoisted(() => ({ active: 0, most: 0, calls: 0 }));
vi.mock('../build', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build')>();
  return {
    ...actual,
    buildAskKeyApp: vi.fn(async () => {
      probe.calls += 1;
      probe.active += 1;
      probe.most = Math.max(probe.most, probe.active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      probe.active -= 1;
      throw new Error('build refused in test');
    }),
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'askkey-queue-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  probe.active = 0;
  probe.most = 0;
  probe.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('two changes to the ask box at the same time', () => {
  it('runs them one after the other, so no two helpers or builds start together', async () => {
    const results = await Promise.allSettled([setAskKey({ on: true }), setAskKey({ on: true, login: true })]);
    expect(results.every((result) => result.status === 'rejected' && result.reason instanceof AskKeyError)).toBe(true);
    expect(probe.calls).toBe(2);
    expect(probe.most).toBe(1);
    // The setting is whole after both: a readable file, and off because the build was refused.
    expect(readAskKeySettings()).toMatchObject({ on: false });
  });
});
