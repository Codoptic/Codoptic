import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { LineRpc, listenPrivately } from '@/lib/browser-bridge/rpc';
import { processShared } from '@/lib/processShared';
import { askBoxAddress } from './address';
import { appPath, binaryPath, buildAskKeyApp } from './build';
import { launchAgentFile, renderLaunchAgent } from './launchAgent';
import { parseShortcut } from './shortcut';
import { askKeyDir, readAskKeySettings, writeAskKeySettings, type AskKeySettings } from './settings';

/**
 * Starts and stops the small ask box app. It is off until the person turns it on. The app gets only a socket and an
 * address: it holds no token and sends no words. Its login agent is written only when the person ticks Start at login.
 */
const run = promisify(execFile);
export class AskKeyError extends Error {}

const state = processShared('askKey', () => ({
  server: null as import('node:net').Server | null,
  rpc: null as LineRpc | null,
  hotkey: 'unknown' as 'unknown' | 'ok' | 'taken',
}));

const socketFile = () => path.join(askKeyDir(), 's');
/** A test with its own state folder writes the login agent there, so the person's own Library is never touched. */
const agentHome = () => (process.env.CODOPTIC_STATE_DIR ? path.join(askKeyDir(), 'home') : os.homedir());

export interface AskKeyView {
  supported: boolean;
  on: boolean;
  login: boolean;
  shortcut: string;
  label: string;
  /** Plain words about the shortcut: why it is refused, or what else uses it. Empty when fine. */
  warnings: string[];
  running: boolean;
  hotkey: 'unknown' | 'ok' | 'taken';
  address: string;
}

export function askKeyView(): AskKeyView {
  const settings = readAskKeySettings();
  const parsed = parseShortcut(settings.shortcut);
  return {
    supported: process.platform === 'darwin',
    on: settings.on,
    login: settings.login,
    shortcut: settings.shortcut,
    label: parsed.ok ? parsed.label : settings.shortcut,
    warnings: parsed.ok ? parsed.clashes : [],
    running: Boolean(state.rpc),
    hotkey: state.rpc ? state.hotkey : 'unknown',
    address: askBoxAddress(settings.port),
  };
}

async function stopHelper(): Promise<void> {
  const old = state.rpc;
  await old?.send('quit', {}).catch(() => undefined);
  for (let i = 0; i < 20 && state.rpc && state.rpc === old; i += 1) await new Promise((resolve) => setTimeout(resolve, 150));
  state.server?.close();
  state.server = null;
  state.rpc = null;
  state.hotkey = 'unknown';
  rmSync(socketFile(), { force: true });
}

async function listen(): Promise<void> {
  if (state.server) return;
  state.server = await listenPrivately(socketFile(), (socket) => {
    const rpc: LineRpc = new LineRpc(socket, 'Codoptic Ask', (message) => {
      if (message.event === 'hello') {
        if (!readAskKeySettings().on || (state.rpc && state.rpc !== rpc)) return void rpc.send('quit').catch(() => undefined);
        state.rpc = rpc;
      }
      if (message.event === 'hotkey') state.hotkey = message.ok === true ? 'ok' : 'taken';
    }, () => {
      if (state.rpc === rpc) state.rpc = null;
    });
  });
  if (!state.server) throw new AskKeyError('Another Codoptic on this Mac is using the ask box.');
}

function writeLoginAgent(settings: AskKeySettings, parsed: { keyCode: number; modifiers: number }): void {
  const file = launchAgentFile(agentHome());
  if (!settings.login) return void rmSync(file, { force: true });
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, renderLaunchAgent({ app: binaryPath(), socket: socketFile(), url: askBoxAddress(settings.port), keyCode: parsed.keyCode, modifiers: parsed.modifiers }), { mode: 0o600 });
}

/** Changes the box one at a time: two presses at once wait for each other, so no two helpers or builds start together. */
const changes = processShared('askKeyChanges', () => ({ tail: Promise.resolve() as Promise<unknown> }));
function queued<T>(task: () => Promise<T>): Promise<T> {
  const next = changes.tail.then(task);
  changes.tail = next.catch(() => undefined);
  return next;
}

/** Turns the box on or off, or changes its shortcut, port or login start. Builds the app once, when its code changed. */
export function setAskKey(change: Partial<AskKeySettings>): Promise<AskKeyView> {
  return queued(() => applyAskKeyChange(change));
}

async function applyAskKeyChange(change: Partial<AskKeySettings>): Promise<AskKeyView> {
  if (process.platform !== 'darwin') throw new AskKeyError('The ask box works on a Mac only.');
  const next: AskKeySettings = { ...readAskKeySettings(), ...change };
  const parsed = parseShortcut(next.shortcut);
  if (!parsed.ok) throw new AskKeyError(parsed.reason);
  if (!next.on) {
    writeAskKeySettings({ ...next, on: false });
    writeLoginAgent({ ...next, login: false }, parsed);
    await stopHelper();
    return askKeyView();
  }
  writeAskKeySettings(next);
  try {
    await buildAskKeyApp();
  } catch (error) {
    writeAskKeySettings({ ...next, on: false });
    throw new AskKeyError(error instanceof Error ? error.message : 'The ask box could not be built.');
  }
  await openHelper(next, parsed);
  return askKeyView();
}

/** Starts the helper and waits for it to connect. Throws when it does not connect in about ten seconds. */
async function openHelper(next: AskKeySettings, parsed: { keyCode: number; modifiers: number }): Promise<void> {
  writeLoginAgent(next, parsed);
  await stopHelper();
  await listen();
  const url = askBoxAddress(next.port);
  await run('/usr/bin/open', ['-g', appPath(), '--args', '--socket', socketFile(), '--url', url, '--key', String(parsed.keyCode), '--mods', String(parsed.modifiers)], { timeout: 20_000 });
  for (let i = 0; i < 40 && !state.rpc; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
  if (!state.rpc) throw new AskKeyError('The ask box did not start. Turn it off and on again.');
}

/**
 * Called once when Codoptic starts. The helper keeps trying to connect, so this listens at once; a helper that is still
 * running then reconnects on its own. If none has connected after `waitMs`, the helper is started (so "on" means on after
 * a Mac restart). Nothing here waits, so the boot is not held up, and a failure only logs: the setting stays on.
 */
export function resumeAskKeyAtBoot(waitMs = 10_000): void {
  if (process.platform !== 'darwin' || !readAskKeySettings().on) return;
  queued(() => listen()).catch((error: unknown) => console.error('[ask box] not listening', error));
  const timer = setTimeout(() => {
    queued(startHelperIfMissing).catch((error: unknown) => console.error('[ask box] the helper did not start', error));
  }, waitMs);
  timer.unref?.();
}

async function startHelperIfMissing(): Promise<void> {
  if (state.rpc) return;
  const settings = readAskKeySettings();
  const parsed = parseShortcut(settings.shortcut);
  if (!settings.on || !parsed.ok) return;
  await buildAskKeyApp();
  await openHelper(settings, parsed);
}

/** Shows the box now, to check it works. Only when it is on and running. */
export async function tryAskKey(): Promise<void> {
  if (!readAskKeySettings().on) throw new AskKeyError('Turn the ask box on first.');
  if (!state.rpc) throw new AskKeyError('The ask box is not running. Turn it off and on again.');
  await state.rpc.send('show', {});
}

