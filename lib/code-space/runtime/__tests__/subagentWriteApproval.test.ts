import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';
import { resolveApproval } from '../pendingToolApproval';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

let tmpDir: string;
let runtimeEvents: Array<{ type: string; payload: unknown }>;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-write-approval-'));
  runtimeEvents = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(autonomy: CodeAgentContext['autonomy']): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-approval',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy,
    emit: () => {},
    emitRuntime: async (type, payload) => {
      runtimeEvents.push({ type, payload });
    },
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

async function waitUntil(test: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!test()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('a writing helper under Review each change', () => {
  it('pauses for the approval of its edit and carries on after it', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'w1', name: 'create_files', input: { files: [{ path: 'out.txt', content: 'hello\n' }] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'c1', name: 'attempt_completion', input: { success: true, summary: 'Wrote out.txt.', completedOriginalRequest: true } }] }))
      .mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { success: true, summary: 'Wrote out.txt.', completedOriginalRequest: true } }] }));
    const runner = new SubagentRunner(makeParent('suggest_only'), { id: 'openai', model: 'test', apiKey: '' }, 'demo');

    const pending = runner.spawn({ role: 'implementer', task: 'Write out.txt', ownedFiles: ['out.txt'], approveWrites: true });
    await waitUntil(() => runtimeEvents.some((event) => event.type === 'tool.approval.required'));
    expect(existsSync(path.join(tmpDir, 'out.txt'))).toBe(false);

    expect(resolveApproval('w1', 'approved')).toBe(true);
    const result = await pending;

    expect(result.success).toBe(true);
    expect(result.summary).not.toMatch(/pending disk write approval/);
    expect(readFileSync(path.join(tmpDir, 'out.txt'), 'utf8')).toBe('hello\n');
  });
});

describe('a writing helper that stops moving after its edit', () => {
  it('is ended as finished with its edit named, not as having changed nothing', async () => {
    // The edit is approved and written, then the helper goes round asking for missing files and never finishes.
    mockedTurn.mockImplementation(async () => {
      const n = mockedTurn.mock.calls.length;
      if (n === 1) return turn({ toolCalls: [{ id: 'w1', name: 'create_files', input: { files: [{ path: 'out.txt', content: 'hello\n' }] } }] });
      return turn({ toolCalls: [{ id: `j${n}`, name: 'read_file', input: { path: `missing-${n}.txt` } }] });
    });
    const runner = new SubagentRunner(makeParent('suggest_only'), { id: 'openai', model: 'test', apiKey: '' }, 'demo');

    const pending = runner.spawn({ role: 'implementer', task: 'Write out.txt', ownedFiles: ['out.txt'], approveWrites: true });
    await waitUntil(() => runtimeEvents.some((event) => event.type === 'tool.approval.required'));
    expect(resolveApproval('w1', 'approved')).toBe(true);
    const result = await pending;

    expect(readFileSync(path.join(tmpDir, 'out.txt'), 'utf8')).toBe('hello\n');
    expect(result.summary).not.toMatch(/nothing changed/);
    expect(result.summary).toMatch(/out\.txt/);
    // It never finished, so it is not reported as finished: its edits are kept, and the step's own check decides.
    expect(result.success).toBe(false);
    expect(result.stalled).toBe(true);
    expect(result.summary).toMatch(/Stopped early/);
    expect(mockedTurn.mock.calls.length).toBeLessThan(40);
  });
});

describe('a helper that makes no progress', () => {
  it('is told once and then ended with the reason, instead of running on', async () => {
    // Each turn asks for a different file that is not there: the answers differ, but no file changes and nothing new is read.
    mockedTurn.mockImplementation(async () => {
      const n = mockedTurn.mock.calls.length;
      return turn({ toolCalls: [{ id: `j${n}`, name: 'read_file', input: { path: `missing-${n}.txt` } }] });
    });
    const runner = new SubagentRunner(makeParent('suggest_only'), { id: 'openai', model: 'test', apiKey: '' }, 'demo');

    const result = await runner.spawn({ role: 'explorer', task: 'Find the bug in calc.js' });

    expect(result.success).toBe(false);
    expect(result.summary).toMatch(/nothing changed/);
    expect(mockedTurn.mock.calls.length).toBeLessThan(30);
  });
});

