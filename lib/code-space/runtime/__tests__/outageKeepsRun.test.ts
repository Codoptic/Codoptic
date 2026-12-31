import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alertPerson } from '@/lib/alerts/service';
import { AgentRuntime } from '../agentRuntime';
import { shortFailure } from '../codeAgentLoop';
import { throughOutages } from '../run/goalDriver';
import { cancelWake } from '../wakes/dispatcher';
import { listWakes } from '../wakes/store';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
vi.mock('@/lib/alerts/service', () => ({ alertPerson: vi.fn(async () => 'sent'), alertNoProgress: vi.fn(async () => undefined) }));
const mocked = vi.mocked(chatTurnWithTools);
const told = vi.mocked(alertPerson);

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);
const realDelay = globalThis.setTimeout;
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => realDelay(resolve, 10));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-outage-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  mocked.mockReset();
  told.mockClear();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const outage = () => Object.assign(new Error('The model provider is unavailable (503)'), { status: 503 });
const done = (summary: string): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `done-${Math.random()}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });

describe('a provider outage during an ordinary run', () => {
  it('waits, says so once, and goes on by itself when the provider comes back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let calls = 0;
    mocked.mockImplementation(async () => {
      calls += 1;
      if (calls <= 12) throw outage();
      return done('Done after the outage.');
    });
    const events: AgentSSEEvent[] = [];
    let finished = false;
    const run = new AgentRuntime().run({
      sessionId: 's-outage', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Check the project' }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (event) => void events.push(event)).finally(() => {
      finished = true;
    });
    // Startup and the growing outage waits both sit on timers. Keep advancing until the run ends.
    for (let step = 0; step < 800 && !finished; step += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
    }
    await run;
    const ended = events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'run.completed' ? [event.event.payload as { status: string }] : []));
    expect(ended).toMatchObject([{ status: 'verified' }]);
    expect(calls).toBeGreaterThanOrEqual(13);
    expect(told).toHaveBeenCalledTimes(1);
  }, 60_000);

  // Hard benchmark of 1 January 2027: waits of 5 minutes, while another run on the same gateway got its answers seconds after they began.
  it('asks again within a minute while the model is missing, and keeps the longer waits for a gateway that is down', async () => {
    const waits = async (error: Error): Promise<number[]> => {
      const seen: number[] = [];
      let calls = 0;
      const work = async (): Promise<string> => {
        calls += 1;
        if (calls <= 7) throw error;
        return 'done';
      };
      const ctx = { runId: 'r', emit: async () => undefined, emitRuntime: async (_: string, payload: { waitMs: number }) => void seen.push(payload.waitMs) };
      expect(await throughOutages(work, work, () => 'stopped', ctx as never, { waitUnitMs: 1, onlyOutages: true, longAfterMin: Number.POSITIVE_INFINITY })).toBe('done');
      return seen;
    };
    const missing = Object.assign(new Error('No key can call the model'), { code: 'model_not_entitled', status: 404 });
    expect(await waits(missing)).toEqual([1 / 3, 2 / 3, 1, 1, 1, 1, 1]);
    expect(await waits(outage())).toEqual([1, 2, 5, 10, 15, 30, 30]);
  });

  it('waits five minutes again once a model has been missing for half an hour', async () => {
    const seen: number[] = [];
    let calls = 0;
    const missing = Object.assign(new Error('No key can call the model'), { code: 'model_not_entitled', status: 404 });
    const work = async (): Promise<string> => {
      calls += 1;
      if (calls <= 34) throw missing;
      return 'done';
    };
    const ctx = { runId: 'r', emit: async () => undefined, emitRuntime: async (_: string, payload: { waitMs: number }) => void seen.push(payload.waitMs) };
    await throughOutages(work, work, () => 'stopped', ctx as never, { waitUnitMs: 1, onlyOutages: true, longAfterMin: Number.POSITIVE_INFINITY });
    expect(seen.slice(2, 31).every((wait) => wait === 1)).toBe(true);
    expect(seen.slice(31)).toEqual([5, 5, 5]);
  });

  it('cuts a long reason at a whole word', () => {
    expect(shortFailure(new Error('Short reason.'))).toBe('Short reason.');
    const cut = shortFailure(new Error(`${'word '.repeat(40)}end`));
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(cut).toMatch(/word…$/);
  });
});
