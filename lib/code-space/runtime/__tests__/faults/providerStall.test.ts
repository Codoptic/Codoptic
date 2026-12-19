import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../../codeAgentLoop';
import { PermissionManager } from '../../permissionManager';
import { TerminalRunner } from '../../terminalRunner';
import { ToolBudget } from '../../toolBudget';
import type { CodeAgentContext } from '../../toolExecutor';
import { createDefaultToolRegistry } from '../../toolRegistry';

// Fault F3 (benchmark spec 2): the provider stalls mid-turn and the run is stopped. The run must end as 'aborted' at
// once, with no hung promise, whether or not the provider honours the abort signal.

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
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fault-f3-'));
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  return {
    root: dir, runId: 'run-stall', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

async function runStalled(honoursSignal: boolean): Promise<{ stopReason?: string; elapsed: number }> {
  const controller = new AbortController();
  mockedTurn.mockImplementation((_session, _messages, _tools, options) => new Promise((_resolve, reject) => {
    if (honoursSignal) {
      (options as { signal?: AbortSignal } | undefined)?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }
    // A provider that does not honour the signal never answers: the promise is left pending.
  }));
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Say done.');
  const started = Date.now();
  setTimeout(() => controller.abort(), 100);
  const result = await loop.run(makeContext(), {
    session: { id: 'openai', model: 'test', apiKey: '' },
    budget: new ToolBudget(1, 40),
    signal: controller.signal,
  });
  return { stopReason: result.stopReason, elapsed: Date.now() - started };
}

describe('fault F3: a stalled provider is stopped by the run abort', () => {
  it('ends as aborted when the provider honours the signal', async () => {
    const outcome = await runStalled(true);
    expect(outcome.stopReason).toBe('aborted');
    expect(outcome.elapsed).toBeLessThan(2_000);
  }, 10_000);

  it('ends as aborted even when the provider ignores the signal', async () => {
    const outcome = await runStalled(false);
    expect(outcome.stopReason).toBe('aborted');
    expect(outcome.elapsed).toBeLessThan(2_000);
  }, 10_000);
});
