import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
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

function finish(summary: string): AssistantTurn {
  return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] };
}
function create(file: string): AssistantTurn {
  return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `c-${file}`, name: 'create_files', input: { files: [{ path: file, content: '// first\n', reason: 'test' }] } }] };
}
function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpDir: string;
let runners: SubagentRunner[] = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-clock-'));
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  await rm(tmpDir, { recursive: true, force: true });
});

function runnerFor(): SubagentRunner {
  const parent: CodeAgentContext = {
    root: tmpDir,
    runId: `run-clock-${runners.length}`,
    projectId: 'proj-1',
    sessionId: 'sess-1',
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
  };
  const runner = new SubagentRunner(parent, SESSION, 'demo');
  runners.push(runner);
  return runner;
}

describe('the time limit counts work, not waiting (F3)', () => {
  it('starts a queued writer its full limit once it has its turn, so a limit is not spent waiting', async () => {
    let aCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'FIRST-A')) {
        aCalls += 1;
        if (aCalls > 1) return finish('A wrote shared.ts');
        await sleep(900);
        return create('shared.ts');
      }
      if (marked(messages, 'QUEUED-B')) return finish('B wrote its part');
      throw new Error('unexpected model call');
    });
    const runner = runnerFor();
    await runner.spawn({ role: 'implementer', task: 'FIRST-A write shared.ts', ownedFiles: ['shared.ts'], background: true });
    const queued = await runner.spawn({ role: 'implementer', task: 'QUEUED-B write shared.ts', ownedFiles: ['shared.ts'], background: true, timeoutMs: 400 });
    expect(queued.summary).toContain('Time limit 0.4 s');
    const waited = await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(waited.text).toContain('B wrote its part');
    expect(waited.text).not.toContain('time limit');
    expect(runner.views().find((view) => view.id === queued.helperId)).toMatchObject({ state: 'done' });
  });

  it('says a helper stopped while it was queued never started', async () => {
    let aCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'FIRST-A')) {
        aCalls += 1;
        if (aCalls > 1) return finish('A wrote held.ts');
        await sleep(300);
        return create('held.ts');
      }
      if (marked(messages, 'QUEUED-C')) return finish('should not run');
      throw new Error('unexpected model call');
    });
    const runner = runnerFor();
    await runner.spawn({ role: 'implementer', task: 'FIRST-A write held.ts', ownedFiles: ['held.ts'], background: true });
    const queued = await runner.spawn({ role: 'implementer', task: 'QUEUED-C write held.ts', ownedFiles: ['held.ts'], background: true });
    expect(runner.stop(queued.helperId!).ok).toBe(true);
    const waited = await runner.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(waited.text).toContain('stopped before it started');
    expect(mockedTurn.mock.calls.filter(([, messages]) => marked(messages, 'QUEUED-C'))).toHaveLength(0);
  });
});
