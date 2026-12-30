import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { WAKE_HEADING, askedFor } from '@/lib/code-space/clarificationAnswers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { appendJobOutput, completeJob, jobControllers, startBackgroundJob } from '../backgroundJobs';
import { afterLong, longTimeout } from '../longTimer';
import { setPaused } from '../pauseSwitch';
import { enqueueSteer } from '../steerQueue';
import type { CodeAgentContext } from '../tools/context';
import { stampOf } from '../tools/fileStamp';
import { isFallingAsleep, takeAsleep, waitFor } from '../tools/waitTool';
import { armWake, cancelWake, wakeNow, type WakeDeps } from '../wakes/dispatcher';
import { listWakes, loadWake, saveWake, takeWake, type Wake } from '../wakes/store';

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
const mocked = vi.mocked(chatTurnWithTools);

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
  mocked.mockReset();
});
afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const ctx = (extra: Partial<CodeAgentContext> = {}) => ({ root, runId: 'run-w', sessionId: 's-w', projectId: 'p', ...extra }) as CodeAgentContext;
const ask = (input: Record<string, unknown>, extra?: Partial<CodeAgentContext>) => waitFor({ id: '1', name: 'wait_for', input }, ctx(extra));
const wakeOf = (extra: Partial<Wake> = {}): Wake => ({ version: 1, sessionId: 's-w', runId: 'run-w', projectRoot: root, projectName: 'p', reason: 'the build', armedAt: Date.now(), dueAt: Date.now() + 60_000, count: 1, quiet: 0, ...extra });
function deps(result: 'started' | 'busy' | 'gone' | 'needs_key' = 'started') {
  const woken: string[] = [];
  const value: WakeDeps = { now: () => Date.now(), wake: vi.fn(async (_wake, message) => (woken.push(message), result)), tellQuiet: vi.fn(async () => undefined) };
  return { value, woken };
}

describe('long timers', () => {
  it('does not fire at once for a wait of ninety days', () => {
    // The clock is stepped without awaiting: the timers look every half minute, so awaiting each look took over 30 s on a busy Mac.
    vi.useFakeTimers();
    try {
      const fired = vi.fn();
      const day = 86_400_000;
      afterLong(90 * day, fired);
      vi.advanceTimersByTime(89 * day);
      expect(fired).not.toHaveBeenCalled();
      vi.advanceTimersByTime(day);
      expect(fired).toHaveBeenCalledTimes(1);
      const signal = longTimeout(40 * day);
      vi.advanceTimersByTime(39 * day);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(day);
      expect((signal.reason as Error).name).toBe('TimeoutError');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('wait_for', () => {
  it('spends a short wait inside the call', async () => {
    const result = await ask({ reason: 'a moment', minutes: 0.001 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/have passed/);
    expect(isFallingAsleep('run-w')).toBe(false);
  });

  it('falls asleep for a long one, and refuses what it cannot wait for', async () => {
    expect((await ask({ reason: 'the nightly build', minutes: 600 })).content).toMatch(/^Asleep until /);
    expect(takeAsleep('run-w')).toMatchObject({ reason: 'the nightly build', sessionId: 's-w' });
    for (const input of [{ minutes: 5 }, { reason: 'x' }, { reason: 'x', at: 'soon' }, { reason: 'x', at: '2020-01-01T09:00' }, { reason: 'x', jobId: 'nope' }, { reason: 'x', path: '../../etc/passwd' }, { reason: 'x', path: '/etc/passwd' }, { reason: 'x', runId: 'run-w' }]) {
      expect((await ask(input)).isError, JSON.stringify(input)).toBe(true);
    }
    expect((await ask({ reason: 'x', minutes: 600 }, { isSubagent: true })).isError).toBe(true);
    expect(isFallingAsleep('run-w')).toBe(false);
  });

  it('lets a helper wait in place without putting the conversation to sleep', async () => {
    const result = await ask({ reason: 'a moment', minutes: 0.001 }, { isSubagent: true });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/have passed/);
    expect(isFallingAsleep('run-w')).toBe(false);
    expect(await listWakes()).toEqual([]);
  });

  it('returns as soon as the person writes', async () => {
    const waiting = ask({ reason: 'x', minutes: 3 });
    setTimeout(() => enqueueSteer('run-w', 'stop waiting'), 50);
    expect((await waiting).content).toMatch(/message from the person/);
  });
});

describe('waking', () => {
  it('wakes when the time comes, once, and tells what happened', async () => {
    const { value, woken } = deps();
    await armWake(wakeOf({ dueAt: Date.now() + 80 }), value);
    await vi.waitFor(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toMatch(new RegExp(`^${WAKE_HEADING}`));
    expect(await loadWake('s-w')).toBeNull();
  });

  it('wakes when a job writes what it waits for or ends, with its output', async () => {
    const job = startBackgroundJob('npm run build', undefined, 'run-w');
    const { value, woken } = deps();
    await armWake(wakeOf({ jobId: job.jobId, pattern: 'READY', jobFrom: 0 }), value);
    appendJobOutput(job.jobId, 'compiling\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(woken).toHaveLength(0);
    appendJobOutput(job.jobId, 'READY\n');
    await vi.waitFor(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toContain('READY');
  });

  it('wakes when a file changes, also when it changed before the watch began', async () => {
    await writeFile(path.join(root, 'out.txt'), 'a');
    const stamp = await stampOf(root, 'out.txt');
    const first = deps();
    await armWake(wakeOf({ path: 'out.txt', stamp }), first.value);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(first.woken).toHaveLength(0);
    await writeFile(path.join(root, 'out.txt'), 'changed');
    await vi.waitFor(() => expect(first.woken).toHaveLength(1), { timeout: 6_000 });
    const second = deps();
    await armWake(wakeOf({ armedAt: Date.now() + 1, path: 'out.txt', stamp }), second.value);
    await vi.waitFor(() => expect(second.woken[0]).toContain('out.txt changed'));
  }, 10_000);

  it('is kept when the project is busy, and held while everything is paused', async () => {
    const busy = deps('busy');
    await armWake(wakeOf(), busy.value);
    await wakeNow('s-w', busy.value);
    expect(await loadWake('s-w')).not.toBeNull();
    await cancelWake('s-w');
    await setPaused(true);
    try {
      const { value, woken } = deps();
      await armWake(wakeOf({ armedAt: Date.now() + 5, dueAt: Date.now() + 20 }), value);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(woken).toHaveLength(0);
      await setPaused(false);
      await vi.waitFor(() => expect(woken).toHaveLength(1));
    } finally {
      await setPaused(false);
    }
  });

  it('can be called off, which ends the job it left running', async () => {
    const controller = new AbortController();
    jobControllers.set('job-x', { runId: 'run-w', controller });
    const { value, woken } = deps();
    await armWake(wakeOf({ dueAt: Date.now() + 60 }), value);
    expect(await cancelWake('s-w')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(woken).toHaveLength(0);
    expect(controller.signal.aborted).toBe(true);
    jobControllers.delete('job-x');
  });

  it('is taken once by two servers, and says so once after five waits that changed nothing', async () => {
    const wake = wakeOf();
    await saveWake(wake);
    const taken = await Promise.all([takeWake('s-w', wake.armedAt), takeWake('s-w', wake.armedAt)]);
    expect(taken.filter(Boolean)).toHaveLength(1);
    const { value } = deps();
    for (const quiet of [4, 5, 6]) await armWake(wakeOf({ quiet }), value);
    expect(value.tellQuiet).toHaveBeenCalledTimes(1);
  });

  it('is not taken for what the person asked', () => {
    const messages = [{ role: 'user', content: 'Build it' }, { role: 'user', content: `${WAKE_HEADING} You ended your turn to wait: x` }] as never;
    expect(askedFor(messages)).toBe('Build it');
  });
});

describe('a run that sleeps', () => {
  it('ends asleep with its work kept, and the same conversation goes on when it wakes', async () => {
    const turn = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
    const seen: ChatMessage[][] = [];
    const turns = [
      turn('create_files', { files: [{ path: 'a.txt', content: 'a\n', reason: 'x' }] }),
      turn('wait_for', { reason: 'the import to finish, then I write b.txt', minutes: 600 }),
      turn('create_files', { files: [{ path: 'b.txt', content: 'b\n', reason: 'x' }] }),
    ];
    mocked.mockImplementation(async (...args: unknown[]) => {
      seen.push(JSON.parse(JSON.stringify(args[1])));
      return turns.shift() ?? turn('attempt_completion', { success: true, completedOriginalRequest: true, summary: 'Both are written.' });
    });
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run({
      sessionId: 's-sleep', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Write a.txt, wait for the import, then write b.txt' }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (event) => void events.push(event));
    const ended = events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'run.completed' ? [event.event.payload as { status: string }] : []));
    expect(ended).toMatchObject([{ status: 'asleep' }]);
    expect(await loadWake('s-sleep')).toMatchObject({ reason: expect.stringContaining('import'), quiet: 0, count: 1 });
    expect(await readdir(root)).toContain('a.txt');

    expect(await wakeNow('s-sleep')).toBe(true);
    await vi.waitFor(async () => expect(await readdir(root)).toContain('b.txt'), { timeout: 15_000 });
    const woke = JSON.stringify(seen.find((messages) => JSON.stringify(messages.at(-1)).includes(WAKE_HEADING)));
    expect(woke).toContain('Write a.txt, wait for the import');
    expect(woke).toContain('create_files');
    expect(await loadWake('s-sleep')).toBeNull();
  }, 30_000);
});
