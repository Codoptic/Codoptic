import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { helperHome } from '../helperRetain';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard, registerTodoBoard, unregisterTodoBoard } from '../todoBoard';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { loadTeam, recordTeamDecision } from '../team/teamStore';
import { alreadyRead } from './alreadyRead';

// A claim puts the item on its member of the team; a release takes it off again. Through the real runner: the helper claims in
// its own step, the test reads the team file while the helper is still running, and again after it ends.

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
const RUN = 'run-items';
const SESSION = 'sess-items';
let tmpDir: string;
let stateDir: string;
let runner: SubagentRunner | undefined;
let board: TodoBoard | undefined;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'team-items-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-items-state-'));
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
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: SESSION, autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    todoBoard,
  };
}

describe('a claim puts the item on its member', () => {
  it('the member lists the item while the helper holds it, and loses it when the helper ends without finishing it', async () => {
    board = new TodoBoard(RUN);
    board.writeChecked([{ id: 'a', text: 'Change the first module' }, { id: 'b', text: 'Change the second module' }]);
    registerTodoBoard(RUN, board);
    recordTeamDecision(tmpDir, helperHome(RUN, SESSION), { team: true, reason: 'Two modules.', title: 'Two modules', runId: RUN });
    const ctx = makeParent(board);
    ctx.userRequest = 'Change both modules.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', { stallAfterMs: 60_000 });
    ctx.spawnSubagent = (request) => runner!.spawn(request);

    let whileHeld: string[] | undefined;
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'claim', name: 'todo_claim', input: { id: 'a' } }] }))
      .mockImplementationOnce(async () => {
        whileHeld = loadTeam(tmpDir, helperHome(RUN, SESSION)).team?.members[0]?.items;
        return turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Stopped before the end.' } }] });
      });

    await runner.spawn({ role: 'implementer', task: 'Change the first module.' });
    expect(whileHeld).toEqual(['a']);
    expect(loadTeam(tmpDir, helperHome(RUN, SESSION)).team?.members[0]?.items).toEqual([]);
    expect(board.list().find((item) => item.id === 'a')?.owner).toBeUndefined();
  }, 30_000);

  it('an item the helper finished stays on its member as its record', async () => {
    board = new TodoBoard(RUN);
    board.writeChecked([{ id: 'a', text: 'Change the first module' }]);
    registerTodoBoard(RUN, board);
    recordTeamDecision(tmpDir, helperHome(RUN, SESSION), { team: true, reason: 'One module.', title: 'One module', runId: RUN });
    const ctx = makeParent(board);
    ctx.userRequest = 'Change it.';
    runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo', { stallAfterMs: 60_000 });
    ctx.spawnSubagent = (request) => runner!.spawn(request);

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'claim', name: 'todo_claim', input: { id: 'a' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'finish', name: 'todo_update', input: { id: 'a', done: true } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Changed it.' } }] }));

    await runner.spawn({ role: 'implementer', task: 'Change the first module.' });
    expect(loadTeam(tmpDir, helperHome(RUN, SESSION)).team?.members[0]?.items).toEqual(['a']);
  }, 30_000);
});
