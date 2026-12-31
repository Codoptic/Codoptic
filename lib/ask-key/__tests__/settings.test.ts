import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAskKeySettings, writeAskKeySettings, DEFAULT_ASK_KEY } from '../settings';
import { launchAgentFile, renderLaunchAgent } from '../launchAgent';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'askkey-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('the ask box settings', () => {
  it('is off, with Option+Space and no login start, until the person turns it on', () => {
    expect(readAskKeySettings()).toEqual(DEFAULT_ASK_KEY);
    expect(DEFAULT_ASK_KEY).toEqual({ on: false, shortcut: 'option+space', login: false, port: 3230 });
  });

  it('keeps what was written, and treats a damaged file as off', () => {
    writeAskKeySettings({ on: true, shortcut: 'control+option+k', login: true, port: 3300 });
    expect(readAskKeySettings()).toEqual({ on: true, shortcut: 'control+option+k', login: true, port: 3300 });
    writeFileSync(path.join(dir, 'ask-key', 'settings.json'), JSON.stringify({ on: true, shortcut: 'banana', port: 99999 }));
    expect(readAskKeySettings()).toEqual({ on: true, shortcut: 'option+space', login: false, port: 3230 });
    writeAskKeySettings({ ...readAskKeySettings(), on: false });
    expect(readAskKeySettings().on).toBe(false);
  });

  it('writes the settings only inside the state folder given to the test', () => {
    writeAskKeySettings({ on: true, shortcut: 'option+space', login: false, port: 3230 });
    expect(existsSync(path.join(dir, 'ask-key', 'settings.json'))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, 'ask-key', 'settings.json'), 'utf8')).on).toBe(true);
  });

  it('renders a login agent that starts the app with its socket, page and shortcut, and never keeps it alive', () => {
    const plist = renderLaunchAgent({ app: '/Applications/Codoptic Ask.app/Contents/MacOS/askkey', socket: '/tmp/s', url: 'http://127.0.0.1:3230/ask', keyCode: 49, modifiers: 2048 });
    expect(plist).toContain('<string>com.codoptic.askkey</string>');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).not.toContain('KeepAlive');
    expect(plist).toContain('<string>http://127.0.0.1:3230/ask</string>');
    expect(launchAgentFile('/Users/example')).toBe('/Users/example/Library/LaunchAgents/com.codoptic.askkey.plist');
  });
});
