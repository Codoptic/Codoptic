import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askKeyView, AskKeyError, setAskKey } from '../runtime';
import { askKeyDir, readAskKeySettings, writeAskKeySettings } from '../settings';

// Every file these tests write goes to a temporary state folder, including the login agent.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'askkey-run-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('turning the ask box on and off', () => {
  it('is off by default and shows the shortcut with its warnings', () => {
    const view = askKeyView();
    expect(view).toMatchObject({ on: false, running: false, shortcut: 'option+space', label: '⌥Space', warnings: [] });
  });

  it('turning it off keeps the settings, and removes the login agent without building anything', async () => {
    writeAskKeySettings({ on: true, shortcut: 'option+space', login: true, port: 3230 });
    const agent = path.join(askKeyDir(), 'home', 'Library', 'LaunchAgents', 'com.codoptic.askkey.plist');
    mkdirSync(path.dirname(agent), { recursive: true });
    writeFileSync(agent, '<plist/>');
    const view = await setAskKey({ on: false });
    expect(view.on).toBe(false);
    expect(readAskKeySettings()).toMatchObject({ on: false, login: true });
    expect(existsSync(agent)).toBe(false);
    expect(existsSync(path.join(askKeyDir(), 'app'))).toBe(false);
  });

  it('refuses a shortcut it cannot read before it changes anything', async () => {
    await expect(setAskKey({ on: true, shortcut: 'space' })).rejects.toBeInstanceOf(AskKeyError);
    expect(readAskKeySettings().on).toBe(false);
  });
});
