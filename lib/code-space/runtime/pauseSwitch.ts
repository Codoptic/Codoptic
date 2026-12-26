import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';

/**
 * Pause all: one persisted switch that holds every Code-mode run at a safe point. While it is on, no schedule fires, no
 * run resumes by itself, and a goal round or model turn that is about to start waits. Commands already running finish;
 * nothing is cancelled. Turning it off wakes every waiting run, where it was.
 */

export interface PauseState {
  paused: boolean;
  /** When the switch was last turned on or off. A schedule that fell due during a pause runs once it is off. */
  changedAt: number;
}

const UNPAUSED: PauseState = { paused: false, changedAt: 0 };

const cache = processShared<{ state: PauseState | null }>('pauseSwitch.state', () => ({ state: null }));
const waiting = processShared('pauseSwitch.waiting', () => new Set<() => void>());

function pauseFile(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  return path.join(base, 'pause.json');
}

function readFromDisk(): PauseState {
  try {
    const parsed = JSON.parse(readFileSync(pauseFile(), 'utf8')) as Partial<PauseState>;
    return typeof parsed.paused === 'boolean' && typeof parsed.changedAt === 'number' ? { paused: parsed.paused, changedAt: parsed.changedAt } : UNPAUSED;
  } catch {
    return UNPAUSED;
  }
}

export function readPauseState(): PauseState {
  cache.state ??= readFromDisk();
  return cache.state;
}

export function isPaused(): boolean {
  return readPauseState().paused;
}

const watching = processShared('pauseSwitch.watching', () => new Set<() => void>());

/** Told each time the switch is turned, so a page that follows the runs shows it at once. */
export function onPauseChange(listener: () => void): () => void {
  watching.add(listener);
  return () => void watching.delete(listener);
}

/** Writes the switch. Tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder. Turning it off wakes every waiting run. */
export function setPaused(paused: boolean, now = Date.now()): PauseState {
  const state: PauseState = { paused, changedAt: now };
  cache.state = state;
  if (!process.env.VITEST || process.env.CODOPTIC_STATE_DIR) {
    const file = pauseFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, file);
  }
  if (!paused) {
    const wake = [...waiting];
    waiting.clear();
    for (const resume of wake) resume();
  }
  for (const listener of [...watching]) listener();
  return state;
}

/** Resolves at once when not paused; otherwise when the switch is turned off. Rejects if the signal aborts first. */
export function waitWhilePaused(signal?: AbortSignal): Promise<void> {
  if (!isPaused()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      waiting.delete(wake);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const wake = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    waiting.add(wake);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Test hook. */
export function resetPauseForTests(): void {
  cache.state = null;
  waiting.clear();
}
