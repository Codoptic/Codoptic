import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { salvageCutOffWrite, salvageNote } from '../cutOffWrite';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys1: a 138k-character SPEC.md in one create_files call hit the output limit; the cut-off call was refused and
// the model wrote the whole file again from the start, minutes of output lost each time.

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

const BODY = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the specification, describing one rule.`).join('\n');
const cutArgs = (text: string, extra = '') => `{"files":[${extra}{"path":"SPEC.md","reason":"Write the spec","content":${JSON.stringify(text).slice(0, -1)}`;

describe('salvageCutOffWrite', () => {
  it('keeps the complete lines of the cut file and files before it whole', () => {
    const cut = BODY.slice(0, 1500);
    const salvage = salvageCutOffWrite({ id: 'c', name: 'create_files', input: {}, partialArguments: cutArgs(cut, '{"path":"a.md","content":"whole\\n","reason":"x"},') })!;
    expect(salvage.input.files[0]).toEqual({ path: 'a.md', content: 'whole\n', reason: 'x' });
    expect(salvage.input.files[1]!.content).toBe(cut.slice(0, cut.lastIndexOf('\n') + 1));
    expect(salvage.cut).toMatchObject({ path: 'SPEC.md', keptLines: cut.slice(0, cut.lastIndexOf('\n')).split('\n').length });
    expect(salvage.cut!.lastLine).toMatch(/^Line \d+ of the specification/);
    expect(salvageNote(salvage, true)).toMatch(/append: true/);
  });

  it('keeps nothing for a call that is not a cut-off create_files, or too little to be worth it', () => {
    expect(salvageCutOffWrite({ id: 'c', name: 'create_files', input: { files: [] } })).toBeNull();
    expect(salvageCutOffWrite({ id: 'c', name: 'edit_file', input: {}, partialArguments: '{"edits":[{"path":"a"' })).toBeNull();
    expect(salvageCutOffWrite({ id: 'c', name: 'create_files', input: {}, partialArguments: cutArgs('short\nline') })).toBeNull();
  });
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-cut-off-write-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('a create_files call cut off at the output limit', () => {
  it('writes the complete lines, tells the model where the file stops, and the rest is appended', async () => {
    const cut = BODY.slice(0, 1500);
    const kept = cut.slice(0, cut.lastIndexOf('\n') + 1);
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call === 1) return turn({ stopReason: 'max_tokens', toolCalls: [{ id: 'w1', name: 'create_files', input: {}, partialArguments: cutArgs(cut) }] });
      if (call === 2) return turn({ toolCalls: [{ id: 'w2', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: BODY.slice(kept.length), reason: 'rest', append: true }] } }] });
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'd', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' } }] });
    });
    const ctx = {
      root: tmpDir, runId: 'run-cut-write', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write SPEC.md');
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'write SPEC.md', evidenceGate: false });
    const results = loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((item) => item.content).join('\n');
    expect(results).toMatch(/hit the output limit while writing SPEC\.md/);
    expect(results).toMatch(/Do not write it again from the start/);
    expect(await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8')).toBe(BODY);
  });

  it('still refuses a cut-off call it cannot recover', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call === 1) return turn({ stopReason: 'max_tokens', toolCalls: [{ id: 'e1', name: 'edit_file', input: {}, partialArguments: '{"edits":[{"path":"a.ts","search":"x' }] });
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'd', name: 'attempt_completion', input: { success: false, completedOriginalRequest: false, summary: 'Stopped.' } }] });
    });
    const ctx = {
      root: tmpDir, runId: 'run-cut-edit', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: edit');
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'edit', evidenceGate: false });
    const results = loop.messages.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []).map((item) => item.content).join('\n');
    expect(results).toMatch(/Not run: your reply hit the output token limit/);
  });
});
