import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { activeRunCount } from '../runCapacity';
import { attachClient, resetRunClientsForTests, trackRun, untrackRun } from '../runClients';

// A headless client is killed while its run waits on a provider that never answers. The run must end and free its
// slot within the lease, so the next batch is not refused with "Too many runs are active".

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
let dir: string | null = null;

beforeEach(() => {
  mockedTurn.mockReset();
  resetRunClientsForTests();
  process.env.CODE_SPACE_HEADLESS_LEASE_MS = '300';
});

afterEach(async () => {
  delete process.env.CODE_SPACE_HEADLESS_LEASE_MS;
  resetRunClientsForTests();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function startRun(headless: boolean, killClient: boolean): Promise<{ done: Promise<void>; events: AgentSSEEvent[] }> {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-run-clients-'));
  await writeFile(path.join(dir, 'package.json'), '{}', 'utf8');
  // The provider never answers and ignores the abort signal: the worst case for a stuck run.
  mockedTurn.mockImplementation(() => new Promise(() => {}));
  const events: AgentSSEEvent[] = [];
  let tracked: string | null = null;
  const done = new AgentRuntime()
    .run(
      {
        sessionId: 's-lease', projectRoot: dir, projectName: 'bench', messages: [{ role: 'user', content: 'Say hi.' }],
        mode: 'ask', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real', openTabs: [], toolBudget: 10, autonomy: 'auto_safe_tools', attachments: [],
      },
      (event) => {
        events.push(event);
        // What the agent route does when it sees run.created.
        if (!tracked && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
          const runId = event.event.runId;
          tracked = runId;
          trackRun(runId, { projectName: 'bench', headless });
          const detach = attachClient(runId);
          if (killClient) setTimeout(detach, 50);
        }
      },
    )
    .finally(() => {
      if (tracked) untrackRun(tracked);
    });
  return { done, events };
}

const outcome = (done: Promise<void>, ms: number) =>
  Promise.race([done.then(() => 'ended'), new Promise<string>((resolve) => setTimeout(() => resolve('still running'), ms))]);

describe('a killed headless client frees its run slot', () => {
  it('ends the run and releases the slot within the lease', async () => {
    const { done } = await startRun(true, true);
    await vi.waitFor(() => expect(activeRunCount()).toBe(1), { timeout: 3000 });
    // Inside the lease the run is still waiting on the provider, so it did not end for another reason.
    expect(await outcome(done, 150)).toBe('still running');
    expect(await outcome(done, 6000)).toBe('ended');
    expect(activeRunCount()).toBe(0);
  }, 15_000);

  it('leaves a browser run alone when its client leaves', async () => {
    const { done } = await startRun(false, true);
    await vi.waitFor(() => expect(activeRunCount()).toBe(1), { timeout: 3000 });
    expect(await outcome(done, 1500)).toBe('still running');
    expect(activeRunCount()).toBe(1);
  }, 15_000);
});
