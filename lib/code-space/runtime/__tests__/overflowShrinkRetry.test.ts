import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AssistantTurn } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ContextOverflowError } from '../contextWindowManager';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// Long-horizon audit, group D (H5): an overflow shrinks the thread in four steps (0.85, 0.7, 0.5, 0.35 of the hard
// limit). Only when all four fail does the run stop, with a typed error the user can act on.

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
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'overflow-shrink-'));
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-overflow',
    projectId: 'proj-overflow',
    sessionId: 'sess-overflow',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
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

const done: AssistantTurn = {
  text: '',
  stopReason: 'end_turn',
  toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }],
};

async function runLoop(): Promise<CodeAgentLoop> {
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Say done.');
  await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60) });
  return loop;
}

describe('overflow shrinks the thread in four steps (audit H5)', () => {
  it('stops with a typed error after the four shrink steps all fail', async () => {
    mockedTurn.mockRejectedValue(new Error('context length exceeded for this request'));
    const error = await runLoop().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ContextOverflowError);
    expect((error as Error).name).toBe('ContextOverflowError');
    expect(mockedTurn).toHaveBeenCalledTimes(5);
  });

  it('strips the evidence bodies from the seed once the third step is reached (audit H5)', async () => {
    const requests: Array<Array<{ role: string; content: string }>> = [];
    let call = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      requests.push(messages.map((message) => ({ role: message.role, content: message.content })));
      call += 1;
      if (call <= 3) throw new Error('context length exceeded for this request');
      return done;
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Say done.\n--- FILE src/a.ts (full content) ---\nSTRIP-MARK body line\nRepository file index\nsrc/a.ts');
    await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60) });
    const before = requests[0]?.find((message) => message.role === 'user')?.content ?? '';
    const after = requests[3]?.find((message) => message.role === 'user')?.content ?? '';
    expect(before).toContain('STRIP-MARK');
    expect(after).not.toContain('STRIP-MARK');
    expect(after).toContain('src/a.ts');
  });

  it('finishes normally when a later shrink step fits', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call < 3) throw new Error('context length exceeded for this request');
      return done;
    });
    // Two overflows are absorbed by shrinking and the run completes. A completed turn can make one more call.
    await expect(runLoop()).resolves.toBeDefined();
    expect(mockedTurn.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe('the overflow retry keeps the turn\'s tool filter', () => {
  it('offers only the tools the turn allows after an overflow, not the full list', async () => {
    const offered: string[][] = [];
    let call = 0;
    mockedTurn.mockImplementation(async (_session, _messages, tools) => {
      call += 1;
      offered.push((tools ?? []).map((tool) => tool.name));
      if (call === 1) throw new Error('context length exceeded for this request');
      return { text: 'Written.', stopReason: 'end_turn', toolCalls: [] };
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Change the file.');
    await loop.run(makeContext([]), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      // The turn may only write: every other tool is filtered out for it.
      writeBy: { turns: 0, tools: ['edit_file'], done: () => false, note: 'Write the change now.' },
    });
    expect(offered[0]).toEqual(['edit_file']);
    expect(offered[1]).toEqual(['edit_file']);
  });
});
