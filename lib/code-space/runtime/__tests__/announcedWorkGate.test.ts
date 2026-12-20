import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { announcesWorkNotDone } from '../completionEvidence';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Bench from-scratch-cli (G1 on 0781c69, attempt 5): after a list_files and a glob the model wrote "The repo only contains README.md. I'll build
// the CLI, tests, and package.json from scratch." with no tool call. A reply with text and no tool call ends the run, so a run that had done
// nothing was recorded as finished in 59 s. The loop now sends it back once when its last words promise work and nothing has been changed.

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

describe('announcesWorkNotDone', () => {
  it.each([
    "The repo only contains README.md. I'll build the CLI, tests, and package.json from scratch.",
    'Let me create the files now.',
    "I will start by adding the option to bin/report.mjs.",
    "I'm going to write the test first.",
    'Now I will update the three callers.',
  ])('is true for "%s"', (text) => expect(announcesWorkNotDone(text)).toBe(true));

  it.each([
    'The default port is 8081, set in src/config.mjs as PORT_DEFAULT.',
    'I changed src/a.mjs and the tests pass.',
    'Which database should I use? I will wait for your answer.',
    'I could not find a test command. I will not guess one.',
    "That function lives in src/users.mjs. If you want it renamed, I'll do that next.",
    '',
  ])('is false for "%s"', (text) => expect(announcesWorkNotDone(text)).toBe(false));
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

async function run(script: Array<Partial<AssistantTurn>>): Promise<{ users: string[]; summary: string | undefined; calls: number }> {
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
  const ctx = {
    root: tmpDir, runId: 'run-ann', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: build a CLI');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'build a CLI' });
  const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
  return { users, summary: result.summary, calls: call };
}

describe('a reply that promises work and calls no tool', () => {
  const list = turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] });
  const promise = turn({ stopReason: 'end_turn', text: "The repo only contains README.md. I'll build the CLI, tests, and package.json from scratch." });

  it('is sent back once when nothing has been changed, and the run goes on', async () => {
    const { users, calls } = await run([list, promise, turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'todo.mjs', content: 'export {};\n' }] } }] }), turn({ stopReason: 'end_turn', text: 'Created todo.mjs.' })]);
    expect(users.join('\n')).toMatch(/said what you will do next, but nothing has been changed/);
    expect(calls).toBe(4);
  });

  it('is sent back only once; a second promise ends the run', async () => {
    const { users, calls } = await run([list, promise, promise]);
    expect(users.filter((text) => /said what you will do next, but nothing has been changed/.test(text))).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it('is not sent back when the run already changed a file', async () => {
    const { users } = await run([
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.mjs', content: 'export {};\n' }] } }] }),
      turn({ stopReason: 'end_turn', text: "Created a.mjs. I'll add the tests next." }),
    ]);
    expect(users.join('\n')).not.toMatch(/said what you will do next/);
  });

  it('is not sent back for an answer that does not promise work', async () => {
    const { users, summary } = await run([list, turn({ stopReason: 'end_turn', text: 'The repository holds only README.md.' })]);
    expect(users.join('\n')).not.toMatch(/said what you will do next/);
    expect(summary).toMatch(/only README/);
  });
});
