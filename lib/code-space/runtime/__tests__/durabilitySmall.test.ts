import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { repairToolPairing } from '../compactionEngine';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolBudget } from '../toolBudget';
import { nearestToolName, unknownToolMessage, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

describe('a call the run stopped in the middle of', () => {
  it('is said to have an unknown outcome when it can have changed something, and not otherwise', () => {
    const call = (id: string, name: string) => ({ id, name, input: {} });
    const fixed = repairToolPairing([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: '', toolCalls: [call('a', 'run_command'), call('b', 'read_file'), call('c', 'mcp__db__insert'), call('d', 'edit_file')] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'd', content: 'edited' }] },
    ]);
    const said = new Map(fixed.flatMap((message) => message.toolResults ?? []).map((result) => [result.toolCallId, result.content]));
    expect(said.get('a')).toMatch(/outcome is not known.*Check what is there now/);
    expect(said.get('c')).toMatch(/outcome is not known/);
    expect(said.get('b')).toMatch(/^No result was recorded/);
    expect(said.get('d')).toBe('edited');
  });
});

describe('a tool name that does not exist', () => {
  const known = createDefaultToolRegistry().list().map((tool) => tool.name);
  it.each([['text_search', 'search_text'], ['readFile', 'read_file'], ['read_fil', 'read_file'], ['edit-file', 'edit_file']])('%s points at %s', (asked, meant) => {
    expect(nearestToolName(asked, known)).toBe(meant);
    expect(unknownToolMessage(asked, known)).toContain(`Did you mean ${meant}?`);
  });
  it.each(['deploy_to_moon', 'grep', 'file'])('%s gets the list instead of a guess', (asked) => {
    expect(nearestToolName(asked, known)).toBeNull();
  });
});

describe('a summary that cannot free enough', () => {
  const saved = process.env.CODE_SPACE_COMPACT_TOKENS;
  let root: string;
  beforeEach(async () => {
    process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
    root = await mkdtemp(path.join(process.cwd(), '.tmp-breaker-'));
    await writeFile(path.join(root, 'a.txt'), 'small\n');
  });
  afterEach(async () => {
    if (saved === undefined) delete process.env.CODE_SPACE_COMPACT_TOKENS;
    else process.env.CODE_SPACE_COMPACT_TOKENS = saved;
    await rm(root, { recursive: true, force: true });
  });

  it('is not made again on every turn', async () => {
    let turns = 0;
    vi.mocked(chatTurnWithTools).mockImplementation(async (): Promise<AssistantTurn> => {
      turns += 1;
      return turns <= 14
        ? { text: '', stopReason: 'tool_use', toolCalls: [{ id: `r${turns}`, name: 'glob', input: { pattern: `*${turns}.txt` } }] }
        : { text: '', stopReason: 'tool_use', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] };
    });
    let compactions = 0;
    const ctx = {
      root, runId: 'run-breaker', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {},
      emitRuntime: async (type: string) => { if (type === 'context.compacted') compactions += 1; },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: look around');
    // The rules alone are larger than the threshold, so no summary can get under it.
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60), task: 'look', constitution: 'rule '.repeat(9_000) });
    expect(turns).toBeGreaterThan(14);
    expect(compactions).toBeLessThanOrEqual(3);
  });
});
