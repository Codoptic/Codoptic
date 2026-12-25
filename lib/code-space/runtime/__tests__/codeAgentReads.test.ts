import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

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
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-reads-'));
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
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

/** The tool results as the model sees them: the last model call carries every result before it. */
function modelToolResults(): string[] {
  const messages = mockedTurn.mock.calls.at(-1)?.[1] as Array<{ toolResults?: Array<{ content: string }> }> | undefined;
  return (messages ?? []).flatMap((message) => message.toolResults ?? []).map((item) => item.content);
}

async function runLoop(events: AgentSSEEvent[]) {
  // Any reply after the scripted ones completes the run, so a run cannot stall on an unscripted call.
  mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'ok' } }] }));
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Look at src.ts');
  await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
  return modelToolResults();
}

const read = (id: string, file = 'src.ts') => ({ id, name: 'read_file', input: { path: file } });

describe('read results in one reply and across replies', () => {
  it('runs two identical reads in one reply once; the second points at the first', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [read('a'), read('b')] }))
      .mockResolvedValueOnce(turn({ text: 'Done.', stopReason: 'end_turn', toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'ok' } }] }));
    const outputs = await runLoop([]);
    expect(outputs[0]).toContain('export const answer = 1;');
    expect(outputs[1]).toMatch(/^Same call as a earlier in this reply/);
  });

  it('returns a pointer for an unchanged short file re-read in a later reply', async () => {
    const body = 'export const answer = 1;\n'.repeat(20); // well under the old 1,500-character floor
    await writeFile(path.join(tmpDir, 'src.ts'), body, 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [read('a')] }))
      .mockResolvedValueOnce(turn({ toolCalls: [read('b')] }))
      .mockResolvedValueOnce(turn({ text: 'Done.', stopReason: 'end_turn', toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'ok' } }] }));
    const outputs = await runLoop([]);
    expect(outputs[0]).toContain('export const answer = 1;');
    expect(outputs[1]).toMatch(/^Unchanged since you read it: src\.ts/);
  });

  it('says what changed, as a diff, when a file re-read in a later reply has changed', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `export const value${i} = ${i};`);
    await writeFile(path.join(tmpDir, 'src.ts'), `${lines.join('\n')}\n`, 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [read('a')] }))
      .mockImplementationOnce(async () => {
        await writeFile(path.join(tmpDir, 'src.ts'), `${lines.map((l, i) => (i === 100 ? 'export const value100 = 9999;' : l)).join('\n')}\n`, 'utf8');
        return turn({ toolCalls: [read('b')] });
      })
      .mockResolvedValueOnce(turn({ text: 'Done.', stopReason: 'end_turn', toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'ok' } }] }));
    const outputs = await runLoop([]);
    expect(outputs[1]).toMatch(/^Changed since you read it: src\.ts/);
    expect(outputs[1]).toMatch(/\+101\texport const value100 = 9999;/);
    expect(outputs[1]).not.toContain('value150 = 150;');
    expect(outputs[1]!.length).toBeLessThan(lines.join('\n').length / 4);
  });
});
