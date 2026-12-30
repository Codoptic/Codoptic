import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resumeAskKeyAtBoot } from '../runtime';
import { askKeyDir, writeAskKeySettings } from '../settings';

// The build is refused on purpose, so the boot check never opens a helper on the person's Mac.
const probe = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../build', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build')>();
  return {
    ...actual,
    buildAskKeyApp: vi.fn(async () => {
      probe.calls += 1;
      throw new Error('build refused in test');
    }),
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'askkey-boot-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  probe.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const socket = () => path.join(askKeyDir(), 's');

describe.runIf(process.platform === 'darwin')('the ask box at Codoptic start', () => {
  it('does nothing and returns at once when the box is off', async () => {
    expect(resumeAskKeyAtBoot(20)).toBeUndefined();
    await wait(80);
    expect(existsSync(socket())).toBe(false);
    expect(probe.calls).toBe(0);
  });

  it('listens at once when the box is on, so a helper still running can connect again', async () => {
    writeAskKeySettings({ on: true, shortcut: 'option+space', login: false, port: 3230 });
    expect(resumeAskKeyAtBoot(5_000)).toBeUndefined();
    await wait(60);
    expect(existsSync(socket())).toBe(true);
  });

  it('tries to start the helper when none has connected after the wait, and keeps the box on if that fails', async () => {
    writeAskKeySettings({ on: true, shortcut: 'option+space', login: false, port: 3230 });
    resumeAskKeyAtBoot(40);
    await wait(250);
    expect(probe.calls).toBe(1);
    expect(JSON.parse(readFileSync(path.join(askKeyDir(), 'settings.json'), 'utf8'))).toMatchObject({ on: true });
  });
});

describe('the ask box at Codoptic start on other systems', () => {
  it('does nothing when the system is not a Mac', async () => {
    const original = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      writeAskKeySettings({ on: true, shortcut: 'option+space', login: false, port: 3230 });
      resumeAskKeyAtBoot(20);
      await wait(80);
      expect(existsSync(socket())).toBe(false);
      expect(probe.calls).toBe(0);
    } finally {
      Object.defineProperty(process, 'platform', { value: original });
    }
  });
});
