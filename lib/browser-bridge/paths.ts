import os from 'node:os';
import path from 'node:path';
import type { BrowserId } from './types';

export const HOST_NAME = 'com.codoptic.bridge';
/** Fixed by the "key" in the extension's manifest, so the browser can tell this extension from any other. */
export const EXTENSION_ID = 'dmijdcalnlcoknaecgkhjeanlbikeflo';

export function bridgeDir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'browser');
}
export const socketPath = () => path.join(bridgeDir(), 's');
export const extensionFolder = () => path.join(bridgeDir(), 'Codoptic extension');

interface Chromium {
  name: string;
  app: string;
  /** Under ~/Library/Application Support: where the browser looks for programs an extension may start. Brave reads Chrome's folder, not its own (tested on Brave 1.101). */
  support: string;
  extensionsPage: string;
}
export const CHROMIUM: Record<Exclude<BrowserId, 'safari'>, Chromium> = {
  chrome: { name: 'Google Chrome', app: 'Google Chrome', support: 'Google/Chrome', extensionsPage: 'chrome://extensions' },
  edge: { name: 'Microsoft Edge', app: 'Microsoft Edge', support: 'Microsoft Edge', extensionsPage: 'edge://extensions' },
  brave: { name: 'Brave', app: 'Brave Browser', support: 'Google/Chrome', extensionsPage: 'brave://extensions' },
};
export const nameOf = (id: BrowserId) => (id === 'safari' ? 'Safari' : CHROMIUM[id].name);

export function hostManifestPath(id: Exclude<BrowserId, 'safari'>): string {
  const base = process.env.CODOPTIC_BROWSER_SUPPORT_DIR || path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(base, CHROMIUM[id].support, 'NativeMessagingHosts', `${HOST_NAME}.json`);
}
