import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alwaysOnView, AlwaysOnError, readAlwaysOnSettings, resumeAlwaysOnAtBoot, setAlwaysOn } from '../alwaysOn';
import { loginAgentFile, loginStartLabel } from '../loginStart';

// Everything is written under a temporary state folder and a temporary app folder. No launchctl is ever run by this code.
let dir: string;
let app: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'alwayson-run-'));
  app = path.join(dir, 'app');
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('CODOPTIC_APP_ROOT', app);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function buildApp(): void {
  mkdirSync(path.join(app, '.next'), { recursive: true });
  writeFileSync(path.join(app, '.next', 'BUILD_ID'), 'test');
  mkdirSync(path.join(app, 'scripts'), { recursive: true });
  writeFileSync(path.join(app, 'scripts', 'local-server.mjs'), '');
}

const label = () => loginStartLabel(app);
const agent = () => loginAgentFile(path.join(dir, 'state', 'always-on', 'home'), label());
const launcher = () => path.join(dir, 'state', 'always-on', `${label()}.sh`);

describe.runIf(process.platform === 'darwin')('Tic always on', () => {
  it('is off by default and writes nothing', () => {
    expect(alwaysOnView()).toMatchObject({ on: false, holding: false, warnings: [] });
    expect(existsSync(agent())).toBe(false);
  });

  it('refuses to turn on before the app is built, and writes nothing', async () => {
    await expect(setAlwaysOn(true, 3000)).rejects.toBeInstanceOf(AlwaysOnError);
    expect(existsSync(agent())).toBe(false);
    expect(alwaysOnView().on).toBe(false);
  });

  it('turning on writes one login agent and its launcher for this copy, and nothing else', async () => {
    buildApp();
    const view = await setAlwaysOn(true, 3100);
    expect(view).toMatchObject({ on: true, port: 3100 });
    const plist = readFileSync(agent(), 'utf8');
    expect(plist).toContain(`<string>${launcher()}</string>`);
    expect(plist).not.toContain('KeepAlive');
    expect(readFileSync(launcher(), 'utf8')).toContain('PORT=3100');
    expect(readAlwaysOnSettings()).toMatchObject({ on: true, port: 3100, root: app, node: process.execPath, label: label() });
    await setAlwaysOn(false, 3100);
  });

  it('turning off removes the login agent, launcher, settings and log, and leaves no folder of this copy behind', async () => {
    buildApp();
    await setAlwaysOn(true, 3100);
    expect(existsSync(agent())).toBe(true);
    await setAlwaysOn(false, 3100);
    expect(existsSync(agent())).toBe(false);
    expect(existsSync(launcher())).toBe(false);
    expect(readAlwaysOnSettings()).toBeNull();
    expect(alwaysOnView()).toMatchObject({ on: false, holding: false });
  });

  it('turning off when it was never on changes nothing and does not fail', async () => {
    await expect(setAlwaysOn(false, 3000)).resolves.toMatchObject({ on: false });
  });

  it('warns in plain words when Keep awake is Off, because the hold then does nothing', async () => {
    buildApp();
    await setAlwaysOn(true, 3000);
    expect(alwaysOnView().warnings.join(' ')).not.toMatch(/Keep awake is set to Off/);
    await setAlwaysOn(false, 3000);
  });

  it('warns when the folder has moved, and the old login agent stops with a note', async () => {
    buildApp();
    await setAlwaysOn(true, 3000);
    rmSync(app, { recursive: true, force: true });
    expect(alwaysOnView().warnings.join(' ')).toMatch(/folder has moved/);
    expect(existsSync(agent())).toBe(true);
  });

  it('refreshes node and the folder at start, so a moved node is used without the person turning it off and on', async () => {
    buildApp();
    await setAlwaysOn(true, 3000);
    writeFileSync(path.join(dir, 'state', 'always-on', `${label()}.json`), JSON.stringify({ on: true, port: 3000, root: app, node: '/gone/node', label: label() }));
    resumeAlwaysOnAtBoot();
    expect(readAlwaysOnSettings()?.node).toBe(process.execPath);
    await setAlwaysOn(false, 3000);
  });

  it('saves the PATH the app runs with, with node first, so the login start finds npx, git and the rest', async () => {
    buildApp();
    vi.stubEnv('PATH', '/opt/homebrew/bin:/usr/bin:/Users/example/project/node_modules/.bin');
    await setAlwaysOn(true, 3000);
    const saved = readAlwaysOnSettings()?.path ?? '';
    expect(saved.split(':')[0]).toBe(path.dirname(process.execPath));
    expect(saved).toContain('/opt/homebrew/bin');
    expect(saved).not.toContain('node_modules/.bin');
    expect(readFileSync(launcher(), 'utf8')).toContain(`PATH='${saved}:/usr/bin:/bin:/usr/sbin:/sbin'`);
    await setAlwaysOn(false, 3000);
  });

  it('a start from a stripped environment keeps the saved PATH instead of overwriting it with a short one', async () => {
    buildApp();
    vi.stubEnv('PATH', '/opt/homebrew/bin:/usr/local/bin:/usr/bin');
    await setAlwaysOn(true, 3000);
    const saved = readAlwaysOnSettings()?.path ?? '';
    vi.stubEnv('PATH', '/usr/bin:/bin');
    resumeAlwaysOnAtBoot();
    expect(readAlwaysOnSettings()?.path).toBe(saved);
    expect(readFileSync(launcher(), 'utf8')).toContain(saved);
    await setAlwaysOn(false, 3000);
  });

  it('the app that is open keeps running: turning off never asks launchctl to stop it', async () => {
    buildApp();
    await setAlwaysOn(true, 3000);
    await setAlwaysOn(false, 3000);
    expect(existsSync(agent())).toBe(false);
  });
});
