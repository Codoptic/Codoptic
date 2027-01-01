import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard, registerTodoBoard, unregisterTodoBoard } from '../todoBoard';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { alreadyRead } from './alreadyRead';

// Nothing else on the list can start, and an item waits for an id that is not on the list: the lead hears one line, once, at
// its next step. Through the real runner: helpers end, and each end gives the board its chance to speak.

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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const RUN = 'run-stalled';
let tmpDir: string;
let stateDir: string;
let runner: SubagentRunner | undefined;
let board: TodoBoard | undefined;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'team-stalled-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-stalled-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  mockedTurn.mockReset();
});
afterEach(async () => {
  runner?.dispose();
  runner = undefined;
  if (board) unregisterTodoBoard(RUN, board);
  board = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function makeParent(todoBoard: TodoBoard): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: 'sess-stalled', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    todoBoard,
  };
}

const finish = () => turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });

describe('an item that waits for an id not on the list', () => {
  it('the lead hears once, when nothing else can start, and not again on the next helper end', async () => {
    board = new TodoBoard(RUN);
    board.writeChecked([
      { id: 'a', text: 'Wire the form to the API', dependsOn: ['z'] },
      { id: 'b', text: 'Already finished', done: true },
    ]);
    registerTodoBoard(RUN, board);
    mockedTurn.mockResolvedValue(finish());
    const ctx = makeParent(board);
    ctx.userRequest = 'Wire the form.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', { stallAfterMs: 60_000 });
    ctx.spawnSubagent = (request) => runner!.spawn(request);

    await runner.spawn({ role: 'implementer', task: 'Look at the form.' });
    const first = runner.takeNotes();
    expect(first.match(/waits for z/g)).toHaveLength(1);
    expect(first).toContain('not on the list');

    await runner.spawn({ role: 'implementer', task: 'Look at the API.' });
    expect(runner.takeNotes()).not.toContain('waits for z');
  }, 30_000);

  it('says nothing while an item is still free to start', async () => {
    board = new TodoBoard(RUN);
    board.writeChecked([
      { id: 'a', text: 'Wire the form to the API', dependsOn: ['z'] },
      { id: 'c', text: 'Write the tests' },
    ]);
    registerTodoBoard(RUN, board);
    mockedTurn.mockResolvedValue(finish());
    const ctx = makeParent(board);
    ctx.userRequest = 'Wire the form.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', { stallAfterMs: 60_000 });
    ctx.spawnSubagent = (request) => runner!.spawn(request);

    await runner.spawn({ role: 'implementer', task: 'Look at the form.' });
    expect(runner.takeNotes()).not.toContain('waits for z');
  }, 30_000);
});
