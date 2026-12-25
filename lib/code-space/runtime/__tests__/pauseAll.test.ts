import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPaused, readPauseState, resetPauseForTests, setPaused, waitWhilePaused } from '../pauseSwitch';

let stateDir = '';

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-pause-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  resetPauseForTests();
});

afterEach(() => {
  setPaused(false);
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('Pause all switch', () => {
  it('is kept on disk, so a restart still finds it on', () => {
    setPaused(true, 1_000);
    resetPauseForTests();
    expect(isPaused()).toBe(true);
    expect(readPauseState()).toEqual({ paused: true, changedAt: 1_000 });
  });

  it('holds a waiting run until the switch is turned off', async () => {
    setPaused(true);
    let released = false;
    const held = waitWhilePaused().then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    setPaused(false);
    await held;
    expect(released).toBe(true);
  });

  it('lets a run through at once when the switch is off', async () => {
    await expect(waitWhilePaused()).resolves.toBeUndefined();
  });

  it('ends a held run when it is stopped, without waiting for the switch', async () => {
    setPaused(true);
    const controller = new AbortController();
    const held = waitWhilePaused(controller.signal);
    controller.abort();
    await expect(held).rejects.toThrow('Aborted');
  });
});
