import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';

/**
 * Keeps the Mac from falling asleep while a run works, so a mission goes on through the night. The screen still turns off, and
 * closing the lid still puts the Mac to sleep. Always unless the person chose otherwise (decided 27 Dec 2026).
 */

export const AWAKE_MODES = ['always', 'mains', 'off'] as const;
export type AwakeMode = (typeof AWAKE_MODES)[number];

const state = processShared('keepAwake', () => ({ holders: new Set<string>(), child: null as ChildProcess | null, mode: null as AwakeMode | null, started: null as AwakeMode | null }));

const stored = () => !process.env.VITEST || Boolean(process.env.CODOPTIC_STATE_DIR);
const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'keep-awake.json');

export function awakeMode(): AwakeMode {
  if (state.mode) return state.mode;
  let mode: AwakeMode = 'always';
  try {
    const value = (JSON.parse(readFileSync(file(), 'utf8')) as { mode?: AwakeMode }).mode;
    if (value && AWAKE_MODES.includes(value)) mode = value;
  } catch { /* never chosen */ }
  return (state.mode = mode);
}

export function setAwakeMode(mode: AwakeMode): void {
  state.mode = mode;
  if (stored()) {
    mkdirSync(path.dirname(file()), { recursive: true });
    const temp = `${file()}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ mode }), { mode: 0o600 });
    renameSync(temp, file());
  }
  apply();
}

/** `-i` holds off idle sleep on any power; `-s` holds off sleep on mains power only. `-w` ends it with Codoptic, however that ends. */
function apply(): void {
  const wanted = state.holders.size ? awakeMode() : 'off';
  if ((state.started ?? 'off') === wanted) return;
  state.child?.kill();
  state.child = null;
  state.started = null;
  if (wanted === 'off' || process.platform !== 'darwin' || (process.env.VITEST && !process.env.CODOPTIC_TEST_AWAKE)) return;
  const child = spawn('/usr/bin/caffeinate', [wanted === 'mains' ? '-s' : '-i', '-w', String(process.pid)], { stdio: 'ignore' });
  state.child = child;
  state.started = wanted;
  const gone = () => {
    if (state.child === child) Object.assign(state, { child: null, started: null });
  };
  child.once('error', gone);
  child.once('exit', gone);
}

/** Held by each run that works; the Mac may sleep again once the last one has let go. */
export function keepAwake(holder: string): () => void {
  state.holders.add(holder);
  apply();
  return () => {
    state.holders.delete(holder);
    apply();
  };
}

export const isAwakeHeld = (): boolean => state.child !== null;
