import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { wipeReport, wipeOldToolResults } from '../compactionEngine';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Round six W2.3: a shortened conversation says so once, to the person and in the record, also when only old tool output was cleared.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-trim-notice-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const read = (id: string, file: string, chars: number) => [
  { role: 'assistant' as const, content: '', toolCalls: [{ id, name: 'read_file', input: { path: file } }] },
  { role: 'tool' as const, content: '', toolResults: [{ toolCallId: id, content: `${file}\n${'x'.repeat(chars)}` }] },
];

describe('the wipe report', () => {
  it('counts what was shortened and the tokens it freed', () => {
    const before = [{ role: 'user' as const, content: 'Task' }, ...Array.from({ length: 6 }, (_, i) => read(`c${i}`, `f${i}.js`, 20_000)).flat()];
    const after = wipeOldToolResults(before, 4, 20_000);
    const report = wipeReport(before, after);
    expect(report.wiped).toBeGreaterThan(0);
    expect(report.freedTokens).toBeGreaterThan(0);
    expect(report.message).toMatch(/shortened/);
    expect(report.message.length).toBeLessThan(200);
  });

  it('reports nothing wiped when nothing was shortened', () => {
    const before = [{ role: 'user' as const, content: 'Task' }, ...read('a', 'a.js', 100)];
    expect(wipeReport(before, wipeOldToolResults(before, 4, 10_000_000)).wiped).toBe(0);
  });
});

describe('old tool output cleared without a summary', () => {
  it('emits one context.trimmed event, with the quiet line, and no context.compacted', async () => {
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'Done.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const events: Array<{ type: string; payload: unknown }> = [];
    const ctx = {
      root: tmpDir, runId: 'run-trim', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: () => {}, emitRuntime: async (type: string, payload: unknown) => { events.push({ type, payload }); },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: read everything');
    // About 900k characters of old reads: past the trim level of a 1M-token window, below its compaction level.
    for (let index = 0; index < 30; index += 1) loop.messages.push(...read(`r${index}`, `services/f${index}.js`, 30_000));
    await loop.run(ctx, { session: { id: 'freerouter', model: 'nvidia/nvidia/nemotron-3-ultra-550b-a55b', apiKey: '' }, budget: new ToolBudget(5, 5), task: 'read everything', requireCompletionCall: false });
    const types = events.map((event) => event.type);
    expect(types).not.toContain('context.compacted');
    const trimmed = events.filter((event) => event.type === 'context.trimmed');
    expect(trimmed).toHaveLength(1);
    const payload = trimmed[0]!.payload as { message: string; wiped: number; freedTokens: number };
    expect(payload.wiped).toBeGreaterThan(0);
    expect(payload.freedTokens).toBeGreaterThan(0);
    expect(payload.message).toMatch(/shortened/);
  });
});
