import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeAsleep, waitFor } from '../tools/waitTool';
import { armWake, cancelWake, startWakes, type WakeDeps } from '../wakes/dispatcher';
import { listWakes, loadWake, takeUnstarted, takeWake, saveWake, type Wake } from '../wakes/store';
import { AgentRuntimeRequestSchema } from '../agentRuntime';
import { createRun, loadRun } from '../goalStore';
import { processShared } from '@/lib/processShared';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-waits-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
});
afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});



const realDelay = globalThis.setTimeout;
/** Lets the disk writes of a wake finish; they are not timers, so fake timers do not run them. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

/** For what is checked next: a busy machine takes longer over a write than any fixed wait. Gives up quietly, so the assertion says what is missing. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500 && !(await done()); i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

const wakeAt = (dueAt: number): Wake => ({ version: 1, sessionId: 's-w', runId: 'run-w', projectRoot: root, projectName: 'p', reason: 'the build', armedAt: Date.now(), dueAt, count: 1, quiet: 0 });

describe('a wake the conversation cannot take', () => {
  it('is kept, tried again on the busy schedule, and the person is told once it has been tried all the way', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const tellLost = vi.fn(async () => undefined);
      const wake = vi.fn(async () => 'gone' as const);
      const value: WakeDeps = { now: () => Date.now(), wake, tellQuiet: vi.fn(async () => undefined), tellLost };
      await armWake(wakeAt(Date.now() + 1_000), value);
      await vi.advanceTimersByTimeAsync(1_000);
      await settle();
      await until(async () => wake.mock.calls.length === 1 && (await loadWake('s-w')) !== null);
      expect(wake).toHaveBeenCalledTimes(1);
      expect(await loadWake('s-w')).not.toBeNull();
      expect(tellLost).not.toHaveBeenCalled();
      // Busy schedule: 1, 2, 5 and 10 minutes after the first try; the fifth try that fails tells the person.
      for (let minute = 0; minute < 30; minute += 1) {
        await vi.advanceTimersByTimeAsync(60_000);
        await settle();
      }
      await until(async () => tellLost.mock.calls.length === 1 && (await loadWake('s-w')) !== null);
      expect(wake.mock.calls.length).toBeGreaterThanOrEqual(5);
      expect(tellLost).toHaveBeenCalledTimes(1);
      expect(await loadWake('s-w')).not.toBeNull();
    } finally {
      // Real timers first: a file lock still held by a retry waits with setTimeout, and a faked one is never advanced here.
      vi.useRealTimers();
      await cancelWake('s-w');
    }
  });
});

describe('a wait that cannot be stored', () => {
  it('is refused, so the model is not told it is asleep when nothing will wake it', async () => {
    const blocker = path.join(dir, 'not-a-folder');
    await writeFile(blocker, 'x');
    process.env.CODOPTIC_STATE_DIR = blocker;
    const result = await waitFor({ id: '1', name: 'wait_for', input: { reason: 'the import', minutes: 600 } }, { root, runId: 'run-disk', sessionId: 's-disk', projectId: 'p' } as never);
    expect(result.isError).toBe(true);
    expect(result.content).not.toMatch(/Asleep until/);
    expect(takeAsleep('run-disk')).toBeUndefined();
    process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  });
});

describe('a server that stops while a wake is starting its run', () => {
  const quiet = (wake: WakeDeps['wake']): WakeDeps => ({ now: () => Date.now(), wake, tellQuiet: async () => undefined });
  const started = () => { processShared('wakes.state', () => ({ started: false })).started = false; };

  it('wakes it after the restart', async () => {
    await saveWake(wakeAt(Date.now() - 1_000));
    // Taken, and then nothing: the server stopped here.
    expect(await takeWake('s-w', undefined, true)).not.toBeNull();
    expect(await listWakes()).toEqual([]);
    const wake = vi.fn(async () => 'started' as const);
    started();
    await startWakes(quiet(wake));
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect([await listWakes(), await takeUnstarted()]).toEqual([[], []]));
  });

  it('does not wake it twice when its run had begun: that one is carried on by itself', async () => {
    await saveWake(wakeAt(Date.now() - 1_000));
    await takeWake('s-w', undefined, true);
    await createRun({ runId: 'run-2', root, request: AgentRuntimeRequestSchema.parse({ sessionId: 's-w', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'go' }], providerId: 'local', model: 'm', apiKey: '', mode: 'code' }) });
    expect(await loadRun('s-w')).toMatchObject({ status: 'active' });
    const wake = vi.fn(async () => 'started' as const);
    started();
    await startWakes(quiet(wake));
    await settle();
    expect(wake).not.toHaveBeenCalled();
    expect(await listWakes()).toEqual([]);
  });
});
