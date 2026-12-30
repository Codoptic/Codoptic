import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseShortcut } from './shortcut';

/** Off until the person turns it on. The shortcut and the login start are kept only here, in the Codoptic state folder. */
export interface AskKeySettings { on: boolean; shortcut: string; login: boolean; /** The port Codoptic runs on, so the box knows which address is Codoptic's own. */ port: number }
export const DEFAULT_ASK_KEY: AskKeySettings = { on: false, shortcut: 'option+space', login: false, port: 3230 };

export const askKeyDir = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'ask-key');
const settingsFile = () => path.join(askKeyDir(), 'settings.json');

export function readAskKeySettings(): AskKeySettings {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<AskKeySettings>;
    const shortcut = typeof raw.shortcut === 'string' && parseShortcut(raw.shortcut).ok ? raw.shortcut : DEFAULT_ASK_KEY.shortcut;
    const port = Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536 ? (raw.port as number) : DEFAULT_ASK_KEY.port;
    return { on: raw.on === true, shortcut, login: raw.login === true, port };
  } catch {
    return { ...DEFAULT_ASK_KEY };
  }
}

export function writeAskKeySettings(next: AskKeySettings): void {
  mkdirSync(askKeyDir(), { recursive: true, mode: 0o700 });
  writeFileSync(settingsFile(), JSON.stringify(next), { mode: 0o600 });
}
