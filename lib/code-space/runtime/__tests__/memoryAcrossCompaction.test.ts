import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { buildCodeSeedMessage, CodeAgentLoop } from '../codeAgentLoop';
import { formatMemoryContext, type MemoryContext } from '../memoryManager';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Project memory must survive every compaction of a run and reach a resumed conversation once, with the current text.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-memory-compact-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const MEMORY_NOTE = 'Use the billing ledger for invoice totals.';
const memoryContext: MemoryContext = {
  entries: [{ path: 'memories/decisions.md', title: 'Decisions', content: MEMORY_NOTE, score: 1, reasons: [], truncated: false, chars: MEMORY_NOTE.length }],
  recommendedFiles: ['memories/decisions.md'],
  budget: { usedChars: MEMORY_NOTE.length, budgetChars: 40_000 },
};

function runContext(root: string, emitRuntime: (type: string) => Promise<void> = async () => {}): CodeAgentContext {
  return {
    root, runId: 'run-memory', projectId: 'p', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime,
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('project memory in a code run', () => {
  it('is not part of the first message, which starts with the task', async () => {
    const seed = await buildCodeSeedMessage(tmpDir, 'fix the invoice totals', { files: [], skeletons: [] } as never, [], undefined, 'test-model', memoryContext);
    expect(seed.startsWith('Task: fix the invoice totals')).toBe(true);
    expect(seed).not.toContain(MEMORY_NOTE);
  });

  it('is still in the thread after a compaction', async () => {
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'Done.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const events: string[] = [];
    const ctx = runContext(tmpDir, async (type) => { events.push(type); });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: fix the invoice totals');
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    for (let index = 0; index < 12; index += 1) loop.messages.push({ role: index % 2 ? 'assistant' : 'user', content: `step ${index} ${'x'.repeat(2_000)}` });
    (loop as unknown as { fresh: boolean }).fresh = true;
    await loop.run(ctx, { session: { id: 'freerouter', model: 'nvidia/nvidia/nemotron-3-ultra-550b-a55b', apiKey: '' }, budget: new ToolBudget(5, 5), task: 'fix the invoice totals', requireCompletionCall: false });
    expect(events).toContain('context.compacted');
    expect(loop.messages.filter((message) => message.content.includes(MEMORY_NOTE))).toHaveLength(1);
  });
});

describe('a continued conversation', () => {
  it('receives the current memory once, in place of the copy it had', () => {
    const loop = new CodeAgentLoop();
    loop.importThread([
      { role: 'system', content: 'System contract.' },
      { role: 'user', content: 'Task: fix the invoice totals' },
      { role: 'user', harness: 'reload', content: formatMemoryContext({ ...memoryContext, entries: [{ ...memoryContext.entries[0]!, content: 'Use the old ledger.' }] }) },
      { role: 'assistant', content: 'Working on it.' },
    ]);
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    const texts = loop.messages.map((message) => message.content);
    expect(texts.filter((text) => text.includes(MEMORY_NOTE))).toHaveLength(1);
    expect(texts.some((text) => text.includes('Use the old ledger.'))).toBe(false);
    expect(loop.messages.length).toBe(4);
  });

  it('places the memory after the brief, so the request keeps its place at the start', () => {
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: fix the invoice totals');
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    expect(loop.messages[1]!.content).toBe('Task: fix the invoice totals');
    expect(loop.messages[2]!.content).toContain(MEMORY_NOTE);
    expect(loop.messages.filter((message) => message.content.includes(MEMORY_NOTE))).toHaveLength(1);
  });
});
