import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import type { AutonomyLevel } from '../domain';
import { autonomyCeiling } from './autonomyCeiling';

/**
 * Full access: one switch for this Mac, agreed to once. While it is on, no run asks for permission, for anything (decided
 * with the user, 26 Dec 2026). Commands that are blocked outright stay blocked and are refused without a question, and the
 * agent's own questions about the work still reach the person.
 */

export interface AccessState { full: boolean; changedAt: number }

const OFF: AccessState = { full: false, changedAt: 0 };
const cache = processShared<{ state: AccessState | null }>('fullAccess.state', () => ({ state: null }));
const listeners = processShared('fullAccess.listeners', () => new Set<() => void>());

const stored = () => !process.env.VITEST || Boolean(process.env.CODOPTIC_STATE_DIR);
const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'access.json');

function read(): AccessState {
  if (!stored()) return OFF;
  try {
    const value = JSON.parse(readFileSync(file(), 'utf8')) as Partial<AccessState>;
    return value.full === true && typeof value.changedAt === 'number' ? { full: true, changedAt: value.changedAt } : OFF;
  } catch {
    return OFF;
  }
}

/** The switch, unless the person who set this server up limited what any run may do. */
export function accessState(): AccessState & { possible: boolean } {
  const possible = autonomyCeiling() === 'full_access_local';
  const state = (cache.state ??= read());
  return { ...state, full: state.full && possible, possible };
}

export const isFullAccess = (): boolean => accessState().full;

/** Nothing this run does waits for a yes. A run where each change waits for the person keeps doing that. */
export const neverAsks = (ctx: { autonomy: AutonomyLevel }): boolean => ctx.autonomy === 'full_access_local' || (ctx.autonomy !== 'suggest_only' && isFullAccess());

export const withAccess = (autonomy: AutonomyLevel): AutonomyLevel => (autonomy !== 'suggest_only' && isFullAccess() ? 'full_access_local' : autonomy);

export function onAccessChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setFullAccess(full: boolean, now = Date.now()): AccessState {
  const state = { full, changedAt: now };
  cache.state = state;
  if (stored()) {
    mkdirSync(path.dirname(file()), { recursive: true });
    const temp = `${file()}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, file());
  }
  for (const listener of [...listeners]) listener();
  return state;
}
