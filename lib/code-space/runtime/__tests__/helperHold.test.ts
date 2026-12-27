import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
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
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };

function reply(text: string): AssistantTurn {
  return { text, toolCalls: [], stopReason: 'end_turn' };
}
function finish(summary: string): AssistantTurn {
  return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] };
}
function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-hold-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const context = (): CodeAgentContext => ({
  root: tmpDir,
  runId: 'run-hold',
  projectId: 'proj-1',
  sessionId: 'sess-hold',
  autonomy: 'auto_safe_tools',
  emit: () => {},
  emitRuntime: async () => undefined,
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
});

describe('a reply in words does not end a run while its helpers work (F10)', () => {
  it('waits for the helper, then reads its report before it finishes', async () => {
    const hold = gate();
    let mainCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HOLD-H look')) {
        await hold.wait;
        return finish('HELPER-REPORT-TEXT');
      }
      mainCalls += 1;
      if (mainCalls === 1) return reply('I have started the look.');
      return reply('Final answer after the helper.');
    });
    const parent = context();
    const runner = new SubagentRunner(parent, SESSION, 'demo');
    try {
      await runner.spawn({ role: 'explorer', task: 'HOLD-H look', background: true });
      const loop = new CodeAgentLoop();
      loop.seed('System.', 'MAIN-TASK: look, then answer.');
      let settled = false;
      const run = loop.run(parent, { session: SESSION, budget: new ToolBudget(40, 60), evidenceGate: false }).then((result) => {
        settled = true;
        return result;
      });
      await sleep(200);
      // The run is still open while its helper works: nothing was stopped.
      expect(settled).toBe(false);
      expect(runner.views()[0]?.state).toBe('running');

      hold.open();
      const result = await run;
      expect(result.success).toBe(true);
      expect(runner.views()[0]?.state).toBe('done');
      // The reply after the wait had the helper's report in front of it.
      const lastMain = mockedTurn.mock.calls.filter(([, messages]) => !marked(messages, 'HOLD-H look')).at(-1);
      expect(JSON.stringify(lastMain?.[1])).toContain('HELPER-REPORT-TEXT');
    } finally {
      runner.dispose();
    }
  }, 20_000);

  it('lets the main agent read and answer a question while the helper still works', async () => {
    const hold = gate();
    let helperCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HOLD-Q ask')) {
        helperCalls += 1;
        if (helperCalls === 1) {
          await sleep(100);
          return { text: '', stopReason: 'tool_use', toolCalls: [{ id: 'ask-1', name: 'tell_main', input: { kind: 'question', text: 'WHICH-FORMAT?' } }] };
        }
        await hold.wait;
        return finish('Done.');
      }
      return reply(marked(messages, 'WHICH-FORMAT?') ? 'Use the short one.' : 'I have started the look.');
    });
    const parent = context();
    const runner = new SubagentRunner(parent, SESSION, 'demo');
    try {
      await runner.spawn({ role: 'explorer', task: 'HOLD-Q ask', background: true });
      const loop = new CodeAgentLoop();
      loop.seed('System.', 'MAIN-TASK: look, then answer.');
      const run = loop.run(parent, { session: SESSION, budget: new ToolBudget(40, 60), evidenceGate: false });
      await vi.waitFor(() => expect(mockedTurn.mock.calls.some(([, messages]) => !marked(messages, 'HOLD-Q ask"') && marked(messages, 'MAIN-TASK') && marked(messages, 'WHICH-FORMAT?'))).toBe(true), { timeout: 5_000 });
      // The question was read while the helper was still at work.
      expect(runner.views()[0]?.state).toBe('running');
      hold.open();
      expect((await run).success).toBe(true);
    } finally {
      runner.dispose();
    }
  }, 20_000);
});
