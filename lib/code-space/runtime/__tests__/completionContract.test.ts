import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';

// A reply with no tool call used to end every run. Models narrate their next step and stop ("Now I have a comprehensive understanding of
// the codebase. Let me write the SPEC.md file." - re-bench r1 writer-score phase A: 13 reads, 247 s, empty SPEC.md). A keyword check on the
// last sentence caught some of these, once per run. Code mode now finishes only through attempt_completion: any text-only reply goes back,
// twice in a row at most, with no phrase matching.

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
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-announced-gate-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function run(script: Array<Partial<AssistantTurn>>, requireCompletionCall = true): Promise<{ users: string[]; summary: string | undefined; calls: number; success: boolean; results: string[] }> {
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
  const ctx = {
    root: tmpDir, runId: 'run-ann', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-ann'),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: build a CLI');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'build a CLI', requireCompletionCall });
  const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
  const results = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content);
  return { users, summary: result.summary, calls: call, success: result.success, results };
}

const TURNED_BACK = /Your reply called no tool, so nothing was done/;

describe('a reply that calls no tool, when the run must finish through attempt_completion', () => {
  const list = turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] });
  const narrate = turn({ stopReason: 'end_turn', text: 'Now I have a comprehensive understanding of the codebase. Let me write the SPEC.md file.' });
  const create = turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n' }] } }] });

  it('is sent back and the run goes on to do the work', async () => {
    const { users, calls } = await run([list, narrate, create, turn({ stopReason: 'end_turn', text: 'Wrote SPEC.md.' })]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(existsSync(path.join(tmpDir, 'SPEC.md'))).toBe(true);
  });

  it('is sent back whatever the words, with no phrase matching', async () => {
    const { users } = await run([list, turn({ stopReason: 'end_turn', text: 'SPEC.md is next on the list.' }), create]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
  });

  it('is sent back after files changed too, when the model stops mid-task', async () => {
    const { users } = await run([create, turn({ stopReason: 'end_turn', text: 'Created SPEC.md. Running the tests now.' }), list]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
  });

  it('ends the run after two sends back in a row, so a model that never calls a tool cannot loop', async () => {
    const { users, calls, summary } = await run([list, narrate, narrate, narrate, narrate]);
    expect(users.filter((text) => TURNED_BACK.test(text))).toHaveLength(2);
    expect(calls).toBe(4);
    expect(summary).toMatch(/Let me write/);
    // It never called attempt_completion, so the run did not succeed (a narrated promise is not a finished task).
    expect((await run([list, narrate, narrate, narrate])).success).toBe(false);
  });

  it('resets the count once a tool runs', async () => {
    const { users } = await run([narrate, narrate, list, narrate, narrate, narrate]);
    expect(users.filter((text) => TURNED_BACK.test(text))).toHaveLength(4);
  });
});

// Re-bench nem-c: the main run ended after its two send-backs, the count stayed spent, and each repair pass then got a
// single talk-only reply. The run gave up with 27 minutes left and the module half written.
describe('a run sent back to work after it ended', () => {
  it('gets its own two send-backs', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => turn({ stopReason: 'end_turn', text: `Let me append the rest (${call++}).` }));
    const ctx = {
      root: tmpDir, runId: 'run-again', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-again'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: build a CLI');
    const opts = { session: { id: 'openai' as const, model: 'test', apiKey: '' }, budget: new ToolBudget(10, 20), task: 'build a CLI', requireCompletionCall: true };
    await loop.run(ctx, opts);
    expect(call).toBe(3);
    await loop.continueWith('Validation failed. Fix it.', ctx, opts);
    expect(call).toBe(6);
  });
});

describe('a reply that calls no tool, in a mode that answers in text', () => {
  it('ends the run with the reply as the answer', async () => {
    const { users, summary, calls } = await run([turn({ stopReason: 'end_turn', text: 'The repository holds only README.md.' })], false);
    expect(users.join('\n')).not.toMatch(TURNED_BACK);
    expect(summary).toMatch(/only README/);
    expect(calls).toBe(1);
  });
});

describe('a successful completion while the task list has open items', () => {
  const todos = turn({ toolCalls: [{ id: 't1', name: 'todo_write', input: { todos: [{ text: 'Write SPEC.md' }, { text: 'Add tests for score.js' }] } }] });
  const complete = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' } }] });
  const OPEN = /your task list still has open items/;

  it('is held once with the open items, whatever the request said', async () => {
    const { results, calls } = await run([todos, complete, complete]);
    const held = results.filter((text) => OPEN.test(text));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatch(/Add tests for score\.js/);
  });

  it('is not held when every item is done', async () => {
    const done = turn({ toolCalls: [{ id: 't2', name: 'todo_write', input: { todos: [{ text: 'Write SPEC.md', done: true }] } }] });
    const { results } = await run([done, complete]);
    expect(results.some((text) => OPEN.test(text))).toBe(false);
  });
});
