import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAKE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { emitHelperSignal } from '../helperBoard';
import { setPaused } from '../pauseSwitch';
import { armWake, cancelWake, startWakes, type WakeDeps } from '../wakes/dispatcher';
import { listWakes, loadWake, saveWake, type Wake } from '../wakes/store';

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-wake-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
});

afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  setPaused(false);
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A run that ended its turn to wait for nothing in particular, so only a helper can wake it. */
const sleeping = (extra: Partial<Wake> = {}): Wake => ({
  version: 1,
  sessionId: 's-helper',
  runId: 'run-helper',
  projectRoot: root,
  projectName: 'p',
  reason: 'the helpers to finish',
  armedAt: Date.now(),
  dueAt: Date.now() + 24 * 60 * 60_000,
  count: 1,
  quiet: 0,
  ...extra,
});

function deps(result: 'started' | 'busy' | 'gone' | 'needs_key' = 'started') {
  const woken: string[] = [];
  const value: WakeDeps = { now: () => Date.now(), wake: vi.fn(async (_wake, message) => (woken.push(message), result)), tellQuiet: vi.fn(async () => undefined) };
  return { value, woken };
}

describe('a background helper wakes a sleeping run', () => {
  it('wakes once when a helper ends while the run sleeps, and says why', async () => {
    const { value, woken } = deps();
    const timed = sleeping();
    await armWake(timed, value);
    emitHelperSignal('run-helper', { kind: 'end', helperId: 'h1' });
    await vi.waitFor(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toMatch(new RegExp(`^${WAKE_HEADING}`));
    expect(woken[0]).toContain('background helper');
    // The timed wait the run was in still goes on afterwards: the helper's news woke it, the wait was not ended (owner decision).
    await vi.waitFor(async () => expect(await loadWake('s-helper')).not.toBeNull());
    const still = await loadWake('s-helper');
    expect(still!.dueAt).toBe(timed.dueAt);
    // Each later helper event wakes the run once more.
    emitHelperSignal('run-helper', { kind: 'end', helperId: 'h2' });
    await vi.waitFor(() => expect(woken).toHaveLength(2));
    expect(woken[1]).toContain('background helper');
  });

  it('wakes on a question or blocker from a helper, but not on a finding', async () => {
    const { value, woken } = deps();
    await armWake(sleeping(), value);
    emitHelperSignal('run-helper', { kind: 'note', helperId: 'h1', asks: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(woken).toHaveLength(0);
    expect(await loadWake('s-helper')).not.toBeNull();
    emitHelperSignal('run-helper', { kind: 'note', helperId: 'h1', asks: true });
    await vi.waitFor(() => expect(woken).toHaveLength(1));
  });

  it('never wakes a run the person stopped', async () => {
    const { value, woken } = deps();
    await armWake(sleeping(), value);
    emitHelperSignal('run-helper', { kind: 'end', helperId: 'h1', runStopped: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(woken).toHaveLength(0);
    expect(await loadWake('s-helper')).not.toBeNull();
  });

  it('is held while everything is paused, and wakes once the pause is lifted', async () => {
    const { value, woken } = deps();
    setPaused(true);
    await armWake(sleeping(), value);
    emitHelperSignal('run-helper', { kind: 'end', helperId: 'h1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(woken).toHaveLength(0);
    setPaused(false);
    await vi.waitFor(() => expect(woken).toHaveLength(1));
  });

  it('a wait saved before a restart still wakes on a helper after the server starts again', async () => {
    await saveWake(sleeping({ sessionId: 's-restart', runId: 'run-restart', armedAt: Date.now() }));
    const { value, woken } = deps();
    await startWakes(value);
    emitHelperSignal('run-restart', { kind: 'end', helperId: 'h1' });
    await vi.waitFor(() => expect(woken).toHaveLength(1));
  });

  it('a wake for another run is not woken by this run\'s helpers', async () => {
    const { value, woken } = deps();
    await armWake(sleeping({ sessionId: 's-other', runId: 'run-other' }), value);
    emitHelperSignal('run-helper', { kind: 'end', helperId: 'h1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(woken).toHaveLength(0);
  });
});
