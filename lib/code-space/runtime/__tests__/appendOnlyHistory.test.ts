import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Long-horizon audit, group D (H1): between compactions the history is append-only. Wiping old tool output on every
// turn past 60% of the threshold rewrote the prefix each request, so the provider's prompt cache missed every turn.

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
const envBefore = { compact: process.env.CODE_SPACE_COMPACT_TOKENS };
let tmpDir: string;
let compactions = 0;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-append-only-'));
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  compactions = 0;
  mockedTurn.mockReset();
});

afterEach(async () => {
  if (envBefore.compact === undefined) delete process.env.CODE_SPACE_COMPACT_TOKENS;
  else process.env.CODE_SPACE_COMPACT_TOKENS = envBefore.compact;
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-append',
    projectId: 'proj-append',
    sessionId: 'sess-append',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async (type: string) => {
      if (type === 'context.compacted') compactions += 1;
    },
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
  };
}

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

describe('history is append-only between compactions (audit H1)', () => {
  it('an earlier tool result is still in the request on later turns, with no compaction', async () => {
    const reads = 9;
    // The marker sits past the 120 characters a wipe keeps, so only a real wipe removes it.
    await writeFile(path.join(tmpDir, 'f0.txt'), `${'first file text. '.repeat(100)}FIRST-RESULT-MARK\n`, 'utf8');
    for (let index = 1; index < reads; index += 1) {
      await writeFile(path.join(tmpDir, `f${index}.txt`), `file ${index} ${'body text. '.repeat(170)}\n`, 'utf8');
    }
    const requests: ChatMessage[][] = [];
    let call = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      requests.push(messages.map((message) => ({ ...message })));
      call += 1;
      if (call <= reads) {
        return turn({ text: `Reading ${call - 1}. ${'working notes '.repeat(65)}`, toolCalls: [{ id: `r${call}`, name: 'read_file', input: { path: `f${call - 1}.txt` } }] });
      }
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Read the files one by one.');
    await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60) });
    expect(compactions).toBe(0);
    const last = requests.at(-1) ?? [];
    expect(last.some((message) => message.content.includes('FIRST-RESULT-MARK') || (message.toolResults ?? []).some((result) => result.content.includes('FIRST-RESULT-MARK')))).toBe(true);
  });
});
