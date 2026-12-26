import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Replies in the kept benchmark traces talked for thousands of characters before one small tool call: two hours between them.

const script: Array<(signal: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>> = [];
const seen: ChatMessage[][] = [];
vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithTools: vi.fn(),
  chatTurnWithToolsStream: (_session: unknown, messages: ChatMessage[], _tools: unknown, options: { signal: AbortSignal }) => {
    seen.push(messages.map((message) => ({ ...message })));
    return script.shift()!(options.signal);
  },
}));

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-talk-'));
  script.length = 0;
  seen.length = 0;
});
afterEach(() => rm(tmpDir, { recursive: true, force: true }));

function makeContext(events: string[] = []): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-talk',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'auto_safe_tools',
    emit: () => undefined,
    emitRuntime: async (type: string) => { events.push(type); },
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

const final = (partial: Partial<AssistantTurn>): ChatWithToolsStreamEvent => ({ type: 'final', turn: { text: '', toolCalls: [], stopReason: 'tool_use', ...partial } });
const done = final({ toolCalls: [{ id: 'd', name: 'attempt_completion', input: { success: false, summary: 'Stopping here.' } }] });
let sent = 0;
const talk = (chars: number, end?: ChatWithToolsStreamEvent) => async function* (signal: AbortSignal): AsyncIterable<ChatWithToolsStreamEvent> {
  for (sent = 0; sent < chars; sent += 1_000) {
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    yield { type: 'text_delta', delta: 'x'.repeat(1_000) };
  }
  yield end ?? done;
};
const run = async (requireCompletionCall = true) => {
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: fix it');
  return loop.run(makeContext(), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), evidenceGate: false, requireCompletionCall });
};

it('stops a reply that only talks, keeps what it said, and asks for the next action', async () => {
  script.push(talk(60_000), talk(0));
  expect((await run()).summary).toContain('Stopping here.');
  expect(sent).toBeLessThan(9_000);
  expect(seen[1]!.at(-2)!.content.length).toBeGreaterThan(6_000);
  expect(seen[1]!.at(-1)!.content).toMatch(/stopped at 6,000 characters/);
});

it('lets the third long reply in a row finish, and never stops one that may answer in words', async () => {
  script.push(talk(60_000), talk(60_000), talk(60_000));
  await run();
  expect(sent).toBe(60_000);
  script.push(talk(60_000, final({ text: 'x'.repeat(60_000), stopReason: 'end_turn' })));
  await run(false);
  expect(sent).toBe(60_000);
});

it('never stops a file written out as plain text', async () => {
  script.push(async function* () {
    yield { type: 'text_delta', delta: 'Let me write the test file.\n\n@@FILE_TEXT@@\n' };
    yield* talk(20_000)(new AbortController().signal);
  });
  await run();
  expect(sent).toBe(20_000);
});
