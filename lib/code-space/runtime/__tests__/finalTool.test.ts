import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ToolSpec } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys4: the fact-check and the code critic each spent every turn reading and recorded no verdict.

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

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-final-tool-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const verdictSpec: ToolSpec = { name: 'record_verdict', description: 'verdict', inputSchema: { type: 'object', properties: {} } };

function context(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-final', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('a run with a final tool it has not called', () => {
  it('is offered only that tool on its last turn, with the note', async () => {
    await writeFile(path.join(tmpDir, 'a.js'), 'module.exports = 1;\n');
    const tools: string[][] = [];
    const notes: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      tools.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      const messages = args[1] as Array<{ role: string; content: string }>;
      notes.push(messages[messages.length - 1]?.content ?? '');
      return turn({ toolCalls: [{ id: `r${tools.length}`, name: 'read_file', input: { path: 'a.js' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review');
    const readSpec: ToolSpec = { name: 'read_file', description: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } };
    await loop.run(context(), {
      session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 3), tools: [readSpec, verdictSpec], evidenceGate: false,
      finalTool: { name: 'record_verdict', done: () => false, note: 'Last turn: record your verdict.' },
    });
    expect(tools).toHaveLength(3);
    expect(tools[0]).toContain('read_file');
    expect(tools[2]).toEqual(['record_verdict']);
    expect(notes[2]).toBe('Last turn: record your verdict.');
  });

  it('ends once the tool is done, with its report, and asks the model for nothing more', async () => {
    let recorded = false;
    vi.mocked(chatTurnWithTools).mockImplementation(async () => {
      recorded = true;
      return turn({ toolCalls: [{ id: 'v1', name: 'record_verdict', input: { verdict: 'concerns', concern: 'half rounds up' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review');
    const result = await loop.run(context(), {
      session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 8), tools: [verdictSpec], evidenceGate: false,
      finalTool: { name: 'record_verdict', done: () => recorded, note: 'Last turn.', report: () => 'half rounds up' },
    });
    expect(result).toMatchObject({ completed: true, success: true, summary: 'half rounds up' });
    expect(chatTurnWithTools).toHaveBeenCalledTimes(1);
  });

  // 26 Dec 2026: both reviewers of a goal run spent their last turns on commands they were no longer offered, and gave no verdict.
  it('does not run another tool the model calls from memory at the end', async () => {
    const terminal = { run: vi.fn(async () => ({ status: 'passed', output: 'ran', exitCode: 0 })) };
    vi.mocked(chatTurnWithTools).mockImplementation(async () => turn({ toolCalls: [{ id: `c${Math.random()}`, name: 'read_file', input: { path: 'a.js' } }] }));
    await writeFile(path.join(tmpDir, 'a.js'), 'const secret = 1;\n');
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review');
    await loop.run({ ...context(), terminal } as never, {
      session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 2), tools: [{ ...verdictSpec, name: 'read_file' }, verdictSpec], evidenceGate: false,
      finalTool: { name: 'record_verdict', done: () => false, note: 'Last turn.' },
    });
    const thread = JSON.stringify(loop.exportThread());
    expect(thread).toContain('This is your last turn, so read_file did not run');
    expect(thread).not.toContain('const secret');
  });

  // Seen by the person, 26 Dec 2026: "Critic reported: Reached the maximum number of agent turns before completing the task."
  it('reads for as long as it needs with no turn limit, and is asked for its verdict when it answers in words', async () => {
    await writeFile(path.join(tmpDir, 'a.js'), Array.from({ length: 60 }, (_, i) => `const x${i} = ${i};`).join('\n'));
    const tools: string[][] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      tools.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      const n = tools.length;
      if (n <= 40) return turn({ toolCalls: [{ id: `r${n}`, name: 'read_file', input: { path: 'a.js', startLine: n, endLine: n } }] });
      return turn({ text: 'It looks right to me.', stopReason: 'end_turn' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review');
    const result = await loop.run(context(), {
      session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(), tools: [{ ...verdictSpec, name: 'read_file' }, verdictSpec], evidenceGate: false,
      finalTool: { name: 'record_verdict', done: () => false, note: 'Record your verdict now.' },
    });
    expect(result.stopReason).not.toBe('turns_exhausted');
    expect(tools).toHaveLength(43);
    expect(tools[40]).toContain('read_file');
    expect(tools[41]).toEqual(['record_verdict']);
  });

  it('keeps every tool once the final tool has been called', async () => {
    const tools: string[][] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      tools.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      return turn({ stopReason: 'end_turn', text: 'ok' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review');
    await loop.run(context(), {
      session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 1), tools: [verdictSpec, { ...verdictSpec, name: 'read_file' }], evidenceGate: false,
      finalTool: { name: 'record_verdict', done: () => true, note: 'x' },
    });
    expect(tools[0]).toEqual(['record_verdict', 'read_file']);
  });
});
