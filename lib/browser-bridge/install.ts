import { execFile } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { dropLinks, linkStatus } from './bridge';
import { bridgeDir, CHROMIUM, EXTENSION_ID, extensionFolder, HOST_NAME, hostManifestPath, nameOf, socketPath } from './paths';
import { BROWSER_IDS, type BrowserId, type BrowsersView } from './types';
import { zipFiles } from './zip';

const run = promisify(execFile);
const source = () => path.join(/* turbopackIgnore: true */ process.cwd(), 'extensions');

interface Saved {
  defaultBrowser: BrowserId;
  /** Browsers the person pressed Connect for. Chrome and Brave share one helper file, so the file alone cannot tell. */
  connected: BrowserId[];
  /** The person turned on Apple scripting for Safari, having read what it allows. */
  safari: boolean;
}
const settingsFile = () => path.join(bridgeDir(), 'settings.json');

export function readBrowserSettings(): Saved {
  try {
    const saved = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<Saved>;
    return { defaultBrowser: BROWSER_IDS.includes(saved.defaultBrowser as BrowserId) ? (saved.defaultBrowser as BrowserId) : 'chrome', connected: BROWSER_IDS.filter((id) => saved.connected?.includes?.(id)), safari: saved.safari === true };
  } catch {
    return { defaultBrowser: 'chrome', connected: [], safari: false };
  }
}
export function saveBrowserSettings(change: Partial<Saved>): void {
  mkdirSync(bridgeDir(), { recursive: true, mode: 0o700 });
  const temp = `${settingsFile()}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ ...readBrowserSettings(), ...change }), { mode: 0o600 });
  renameSync(temp, settingsFile());
}

export function extensionVersion(): string {
  return (JSON.parse(readFileSync(path.join(source(), 'browser', 'manifest.json'), 'utf8')) as { version: string }).version;
}

/** Puts the current extension and its helper in Codoptic's own folder, where the browser loads them from. */
export function prepareFiles(): void {
  mkdirSync(bridgeDir(), { recursive: true, mode: 0o700 });
  cpSync(path.join(source(), 'browser'), extensionFolder(), { recursive: true });
  cpSync(path.join(source(), 'browser-host.mjs'), path.join(bridgeDir(), 'host.mjs'));
  // The browser starts one file with no arguments of ours, so this one names the program, the script and the socket.
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  const start = path.join(bridgeDir(), 'start-helper');
  writeFileSync(start, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(bridgeDir(), 'host.mjs'))} ${quote(socketPath())}\n`);
  chmodSync(start, 0o700);
}

export function hostManifest(): string {
  return JSON.stringify({ name: HOST_NAME, description: 'Codoptic on this computer', path: path.join(bridgeDir(), 'start-helper'), type: 'stdio', allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }, null, 2);
}

/** Whether the browser is set up for this copy of Codoptic, and not for another one with its own folder. */
function isOurs(id: Exclude<BrowserId, 'safari'>): boolean {
  try {
    return (JSON.parse(readFileSync(hostManifestPath(id), 'utf8')) as { path?: string }).path === path.join(bridgeDir(), 'start-helper');
  } catch {
    return false;
  }
}

export function connectBrowser(id: BrowserId): void {
  if (id === 'safari') return saveBrowserSettings({ safari: true });
  prepareFiles();
  mkdirSync(path.dirname(hostManifestPath(id)), { recursive: true });
  writeFileSync(hostManifestPath(id), hostManifest());
  saveBrowserSettings({ connected: [...new Set([...readBrowserSettings().connected, id])] });
}

export function disconnectBrowser(id: BrowserId): void {
  if (id === 'safari') saveBrowserSettings({ safari: false });
  else {
    const connected = readBrowserSettings().connected.filter((item) => item !== id);
    saveBrowserSettings({ connected });
    const shared = connected.some((item) => item !== 'safari' && hostManifestPath(item) === hostManifestPath(id));
    if (!shared && isOurs(id)) rmSync(hostManifestPath(id));
    dropLinks(id);
  }
}

const installed = (id: BrowserId) => (id === 'safari' ? existsSync('/Applications/Safari.app') : ['/Applications', path.join(process.env.HOME ?? '', 'Applications')].some((dir) => existsSync(path.join(dir, `${CHROMIUM[id].app}.app`))));

export function browsersView(): BrowsersView {
  const saved = readBrowserSettings();
  return {
    supported: process.platform === 'darwin',
    defaultBrowser: saved.defaultBrowser,
    extensionFolder: extensionFolder(),
    extensionVersion: extensionVersion(),
    browsers: BROWSER_IDS.map((id) => {
      if (id === 'safari') return { id, name: 'Safari', installed: installed(id), setUp: saved.safari, connected: saved.safari, paused: false, profiles: saved.safari ? 1 : 0 };
      return { id, name: nameOf(id), installed: installed(id), setUp: saved.connected.includes(id) && isOurs(id), ...linkStatus(id) };
    }),
  };
}

export function extensionZip(): Buffer {
  const root = path.join(source(), 'browser');
  const names = (readdirSync(root, { recursive: true, withFileTypes: true })).filter((item) => item.isFile() && !item.name.startsWith('.')).map((item) => path.relative(root, path.join(item.parentPath, item.name))).sort();
  return zipFiles(names.map((name) => ({ name: `Codoptic extension/${name}`, data: readFileSync(path.join(root, name)) })));
}

/** Opens the browser at its extensions page, or shows the extension's folder in Finder. */
export async function openExtensionsPage(id: Exclude<BrowserId, 'safari'>): Promise<void> {
  await run('/usr/bin/open', ['-a', CHROMIUM[id].app, CHROMIUM[id].extensionsPage]);
}
export async function showExtensionFolder(): Promise<void> {
  prepareFiles();
  await run('/usr/bin/open', ['-R', extensionFolder()]);
}

/** On start: refreshes the files of a browser that is set up, so it always loads the version this Codoptic expects. */
export function refreshIfSetUp(): void {
  if (BROWSER_IDS.some((id) => id !== 'safari' && isOurs(id))) prepareFiles();
}
