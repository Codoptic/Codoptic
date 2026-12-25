import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { LineRpc, listenPrivately } from '@/lib/browser-bridge/rpc';
import { BrowserError } from '@/lib/browser-bridge/types';
import { processShared } from '@/lib/processShared';

/**
 * The Codoptic app: small, built on this Mac from extensions/mac-helper, and kept in Applications, where System Settings looks
 * for apps to allow. macOS lists it under its own name and logo. It is off until the person turns it on, and opened through macOS (not as our child), so what they allow is allowed to it alone.
 */
const run = promisify(execFile);
const source = () => path.join(/* turbopackIgnore: true */ process.cwd(), 'extensions', 'mac-helper', 'main.swift');
const macDir = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'mac');
const APP_ID = 'com.codoptic.mac';
const icon = () => path.join(path.dirname(source()), 'Codoptic.icns');
/** Another state folder is a test, which must not touch the person's own app. */
const appFolder = () => {
  if (process.env.CODOPTIC_STATE_DIR) return macDir();
  try {
    accessSync('/Applications', constants.W_OK);
    return '/Applications';
  } catch {
    return path.join(os.homedir(), 'Applications');
  }
};
const appPath = () => path.join(appFolder(), 'Codoptic.app');
const isOurs = (app: string) => {
  try {
    return readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8').includes(`<string>${APP_ID}</string>`);
  } catch {
    return false;
  }
};
const settingsFile = () => path.join(macDir(), 'settings.json');

export type Access = 'view' | 'control';
const state = processShared('macControl', () => ({
  server: null as net.Server | null,
  rpc: null as LineRpc | null,
  starting: null as Promise<LineRpc> | null,
  /** What the person allowed, by conversation and app. Gone when Codoptic restarts or they stop the agent. */
  grants: new Map<string, Access>(),
  stoppedAt: 0,
}));

export interface MacControlView {
  supported: boolean;
  on: boolean;
  running: boolean;
  accessibility: boolean;
  screen: boolean;
}

/** A running app learns of a new screen permission only when it starts again. */
export async function restartHelper(): Promise<void> {
  const old = state.rpc;
  await old?.send('quit').catch(() => undefined);
  // It finishes what it is doing first, which can be waiting for the person to let go of the mouse.
  for (let i = 0; i < 80 && state.rpc === old && old; i += 1) await new Promise((resolve) => setTimeout(resolve, 150));
  if (old && state.rpc === old) throw new BrowserError('busy', 'The helper is still busy. Wait a moment, then try again.');
  await helper();
}

export const isMacControlOn = (): boolean => {
  try {
    return (JSON.parse(readFileSync(settingsFile(), 'utf8')) as { on?: boolean }).on === true;
  } catch {
    return false;
  }
};

export const grantKey = (sessionId: string, app: string) => `${sessionId}\u0001${app}`;
export const accessTo = (sessionId: string, app: string): Access | undefined => state.grants.get(grantKey(sessionId, app));
export const grantAccess = (sessionId: string, app: string, access: Access) => void state.grants.set(grantKey(sessionId, app), access);
/** The person pressed Esc twice, or chose Stop in the menu bar, at or after this time. */
export const stoppedSince = (time: number) => state.stoppedAt >= time;

const socketFile = () => path.join(macDir(), 's');

async function listen(): Promise<void> {
  if (state.server) return;
  state.server = await listenPrivately(socketFile(), (socket) => {
    const rpc: LineRpc = new LineRpc(socket, 'The Codoptic app', (message) => {
      if (message.event === 'hello') {
        // A second copy, or one that started after the person turned this off, has nothing to do.
        if (!isMacControlOn() || (state.rpc && state.rpc !== rpc)) return void rpc.send('quit').catch(() => undefined);
        state.rpc = rpc;
      }
      // Said again on hello, in case the link was down when the person stopped it.
      if (message.event === 'stopped' || (message.event === 'hello' && message.stopped === true)) {
        state.stoppedAt = Date.now();
        state.grants.clear();
      }
    }, () => {
      if (state.rpc === rpc) state.rpc = null;
    });
  });
  if (!state.server) throw new BrowserError('elsewhere', 'Another Codoptic on this Mac is using the helper.');
}

/** Builds the app when it is missing or its code changed. macOS asks for its permissions again after a change, so only then. */
export async function buildHelper(): Promise<void> {
  const version = createHash('sha256').update(readFileSync(source())).update(readFileSync(icon())).digest('hex').slice(0, 12);
  const mark = path.join(macDir(), 'built');
  if (existsSync(appPath()) && !isOurs(appPath())) throw new BrowserError('taken', `There is another app called Codoptic in ${appFolder()}. Move or rename it, then try again.`);
  if (existsSync(appPath()) && existsSync(mark) && readFileSync(mark, 'utf8') === version) return;
  mkdirSync(macDir(), { recursive: true, mode: 0o700 });
  const next = path.join(macDir(), 'next.app');
  rmSync(next, { recursive: true, force: true });
  mkdirSync(path.join(next, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(path.join(next, 'Contents', 'Resources'));
  copyFileSync(icon(), path.join(next, 'Contents', 'Resources', 'Codoptic.icns'));
  writeFileSync(path.join(next, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${APP_ID}</string>
<key>CFBundleName</key><string>Codoptic</string>
<key>CFBundleIconFile</key><string>Codoptic</string>
<key>CFBundleExecutable</key><string>helper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
  try {
    await run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`, source(), '-o', path.join(next, 'Contents', 'MacOS', 'helper')], { timeout: 180_000 });
    await run('/usr/bin/codesign', ['--force', '--sign', '-', next], { timeout: 30_000 });
  } catch (error) {
    const said = String((error as { stderr?: string }).stderr ?? error);
    console.error('[mac helper]', said.slice(0, 2_000));
    throw new BrowserError('build', /xcode-select|developer tools|unable to find utility/i.test(said) ? "Apple's command line tools are missing. In Terminal, run xcode-select --install, then try again." : 'The helper could not be built on this Mac. The reason is in Codoptic’s log.');
  }
  // The app this replaces, by its first name, which lived where no one could find it.
  rmSync(path.join(macDir(), 'Codoptic Helper.app'), { recursive: true, force: true });
  if (!process.env.CODOPTIC_STATE_DIR) {
    // macOS keeps showing a rebuilt app as allowed while refusing it, so its own old answers are taken back and asked for again.
    for (const what of ['Accessibility', 'ScreenCapture']) await run('/usr/bin/tccutil', ['reset', what, APP_ID]).catch(() => undefined);
  }
  mkdirSync(appFolder(), { recursive: true });
  rmSync(appPath(), { recursive: true, force: true });
  renameSync(next, appPath());
  writeFileSync(mark, version);
}

/** The helper, started if it is not running. */
export async function helper(): Promise<LineRpc> {
  if (process.platform !== 'darwin') throw new BrowserError('unsupported', 'Using other apps works on a Mac only.');
  if (!isMacControlOn()) throw new BrowserError('off', 'Using Mac apps is off. The person can turn it on in Settings, Mac apps.');
  if (state.rpc) return state.rpc;
  state.starting ??= (async () => {
    await listen();
    await buildHelper();
    // -g keeps it from taking the front, and going through macOS gives it an identity of its own. One already running just calls back.
    await run('/usr/bin/open', ['-g', appPath(), '--args', socketFile()]);
    for (let i = 0; i < 60; i += 1) {
      if (state.rpc) return state.rpc;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new BrowserError('noStart', 'The Codoptic app did not start. Turn it off and on again in Settings, Mac apps.');
  })().finally(() => { state.starting = null; });
  return state.starting;
}

export async function macControlView(): Promise<MacControlView> {
  const on = isMacControlOn();
  const now = on && state.rpc ? await state.rpc.send<{ accessibility: boolean; screen: boolean }>('status').catch(() => null) : null;
  return { supported: process.platform === 'darwin', on, running: Boolean(now), accessibility: now?.accessibility ?? false, screen: now?.screen ?? false };
}

export async function setMacControl(on: boolean): Promise<void> {
  mkdirSync(macDir(), { recursive: true, mode: 0o700 });
  writeFileSync(settingsFile(), JSON.stringify({ on }), { mode: 0o600 });
  if (on) return void (await helper().catch((error: unknown) => {
    writeFileSync(settingsFile(), JSON.stringify({ on: false }), { mode: 0o600 });
    throw error;
  }));
  state.grants.clear();
  await state.rpc?.send('quit').catch(() => undefined);
}

/** Test hook. */
export async function stopMacControl(): Promise<void> {
  state.grants.clear();
  state.rpc?.socket.destroy();
  state.rpc = null;
  const server = state.server;
  state.server = null;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
}
