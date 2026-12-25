import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys3b: a 194k-token thread on a 1M-token model was summarised because it held more than 240 messages.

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

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-compact-size-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('a long thread of small messages', () => {
  it('is not compacted while it fits the model window', async () => {
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'Done.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const events: string[] = [];
    const ctx = {
      root: tmpDir, runId: 'run-size', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => {}, emitRuntime: async (type: string) => { events.push(type); },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going');
    for (let index = 0; index < 300; index += 1) loop.messages.push({ role: index % 2 ? 'assistant' : 'user', content: `step ${index}` });
    await loop.run(ctx, { session: { id: 'freerouter', model: 'nvidia/nvidia/nemotron-3-ultra-550b-a55b', apiKey: '' }, budget: new ToolBudget(5, 5), task: 'keep going', requireCompletionCall: false });
    expect(events).not.toContain('context.compacted');
    expect(loop.messages.filter((message) => message.content.startsWith('step ')).length).toBe(300);
  });
});

describe('wiping old tool results down to a target (re-bench sys10)', () => {
  const read = (id: string, path: string, chars: number) => [
    { role: 'assistant' as const, content: '', toolCalls: [{ id, name: 'read_file', input: { path } }] },
    { role: 'tool' as const, content: '', toolResults: [{ toolCallId: id, content: `${path}\n${'x'.repeat(chars)}` }] },
  ];

  it('wipes the oldest results only until the thread is under the target, and says which file to read again', async () => {
    const { wipeOldToolResults, estimateThreadTokens } = await import('../compactionEngine');
    const thread = [{ role: 'user' as const, content: 'Task' }, ...Array.from({ length: 10 }, (_, i) => read(`c${i}`, `services/f${i}.js`, 40_000)).flat()];
    expect(estimateThreadTokens(thread)).toBeGreaterThan(100_000);
    const wiped = wipeOldToolResults(thread, 4, 60_000);
    const kept = wiped.filter((m) => m.role === 'tool').map((m) => !m.toolResults![0]!.content.includes('[prior tool result wiped'));
    // Each read is about 10k tokens and the thread about 100k: five are wiped to fall under 60k; the five newest stay whole.
    expect(kept).toEqual([false, false, false, false, false, true, true, true, true, true]);
    expect(estimateThreadTokens(wiped)).toBeLessThanOrEqual(60_000);
    expect(wiped[2]!.toolResults![0]!.content).toMatch(/Get it back exactly with read_file \{"path":"services\/f0\.js"\}\.\]$/);
  });

  it('wipes an earlier copy of the same read before anything older', async () => {
    const { wipeOldToolResults } = await import('../compactionEngine');
    const thread = [{ role: 'user' as const, content: 'Task' }, ...read('a', 'a.js', 40_000), ...read('b', 'b.js', 40_000), ...read('a2', 'a.js', 40_000), ...Array.from({ length: 4 }, (_, i) => read(`r${i}`, `r${i}.js`, 400)).flat()];
    const wiped = wipeOldToolResults(thread, 4, 25_000);
    const status = wiped.filter((m) => m.role === 'tool').slice(0, 3).map((m) => m.toolResults![0]!.content.includes('[prior tool result wiped'));
    expect(status).toEqual([true, false, false]);
  });

  it('wipes every old result without a target, as before', async () => {
    const { wipeOldToolResults } = await import('../compactionEngine');
    const thread = Array.from({ length: 6 }, (_, i) => read(`c${i}`, `f${i}.js`, 1_000)).flat();
    const wiped = wipeOldToolResults(thread, 4);
    expect(wiped.filter((m) => m.role === 'tool').map((m) => m.toolResults![0]!.content.includes('wiped'))).toEqual([true, true, false, false, false, false]);
  });
});
