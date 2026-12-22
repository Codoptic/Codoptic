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

// Re-bench round 2: two runs ended with an empty SPEC.md after three silent turns. A reasoning model spent the 8192-token
// output budget before finishing one long create_files call; each retry got the same budget. A cut-off turn now runs again
// with twice the room (32k default, up to 131k), inside what the context window leaves.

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
/** The thread as sent on each model call: the loop passes its live array, which later turns change. */
const sentMessages: Array<Array<{ role: string; content: string }>> = [];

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
  sentMessages.length = 0;
  mockedTurn.mockImplementation(async (...args: unknown[]) => {
    sentMessages.push(JSON.parse(JSON.stringify(args[1])) as Array<{ role: string; content: string }>);
    return turn(script[Math.min(call++, script.length - 1)]!);
  });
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


describe('a turn cut off at the output limit', () => {
  const cut = turn({ stopReason: 'max_tokens', text: '' });
  const create = turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n' }] } }] });

  it('runs again with twice the room, up to two times, and the run goes on', async () => {
    // Each cut-off offers a plain-text write; the end line alone gives the tools back.
    const notAFile = turn({ stopReason: 'end_turn', text: '@@END_OF_FILE@@' });
    await run([cut, notAFile, cut, notAFile, create, turn({ stopReason: 'end_turn', text: 'Wrote SPEC.md.' })]);
    const budgets = mockedTurn.mock.calls.map((call) => (call[3] as { maxTokens?: number } | undefined)?.maxTokens);
    expect(budgets.slice(0, 3)).toEqual([undefined, 65_536, 65_536]);
    // Doubled again, but held inside what the 128k default window leaves after the prompt.
    expect(budgets[3]).toBeGreaterThan(65_536);
    expect(budgets[3]).toBeLessThan(128_000);
    expect(existsSync(path.join(tmpDir, 'SPEC.md'))).toBe(true);
  });

  it('drops the cut-off reply instead of answering it', async () => {
    const { users } = await run([turn({ stopReason: 'max_tokens', text: 'Now I will write the whole spec: # Spe' }), create]);
    const assistants = mockedTurn.mock.calls.at(-1)![1] as Array<{ role: string; content: string }>;
    expect(assistants.some((message) => message.role === 'assistant' && message.content.includes('# Spe'))).toBe(false);
    void users;
  });

  // Re-bench sys2: a 32,768-token reply arrived with no tool call (the gateway sends a tool call only once it is complete), and the
  // model, which never saw the discarded reply, wrote the same whole file again. It is now told, once per cut-off reply.
  it('tells the model the reply was discarded and to write the file as plain text, with one note at a time', async () => {
    await run([turn({ stopReason: 'max_tokens', usage: { completionTokens: 32_768 } }), turn({ stopReason: 'max_tokens' }), create, turn({ stopReason: 'end_turn', text: 'Wrote SPEC.md.' })]);
    const sent = sentMessages[1]!;
    expect(sent.at(-1)).toMatchObject({ role: 'user' });
    expect(sent.at(-1)!.content).toMatch(/reached the output limit \(32768 tokens\) before any tool call in it was complete/);
    expect(sent.at(-1)!.content).toMatch(/If it was a file, write it now as plain text instead: its path from the project root alone on the first line/);
    const third = sentMessages[2]!;
    expect(third.filter((message) => message.content.startsWith('Your last reply reached the output limit'))).toHaveLength(1);
  });

  it('stops answering cut-off replies with notes after three in a row', async () => {
    await run([cut, cut, cut, cut, cut, cut, cut, cut], false);
    // Three notes, each followed by one plain-text reply that names no file, then the run stops.
    expect(mockedTurn.mock.calls.length).toBeLessThanOrEqual(7);
  });
});
