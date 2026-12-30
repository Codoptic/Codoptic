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

// A helper continued while it waits for another run's file claim, then stopped before it starts, must not stay "busy" for ever:
// a later continuation has to be allowed (the first one never ran, so nothing is running).
const mockedTurn = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}
function finish(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}
function create(file: string, content: string): AssistantTurn {
  return turn({ toolCalls: [{ id: `c-${file}-${content.length}`, name: 'create_files', input: { files: [{ path: file, content, reason: 'test' }] } }] });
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
let runners: SubagentRunner[] = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-queued-stop-'));
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  await rm(tmpDir, { recursive: true, force: true });
});

function parentFor(runId: string, signal?: AbortSignal): CodeAgentContext {
  return {
    root: tmpDir,
    runId,
    projectId: 'proj-1',
    sessionId: `sess-${runId}`,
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
    signal,
  };
}

describe('a helper stopped while queued on a file claim', () => {
  it('can be continued again once the claim is free', async () => {
    const release = gate();
    let holdCalls = 0;
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'CONTINUE-TWO')) return finish('TWO continued');
      if (marked(messages, 'FIRST-TWO')) return finish('TWO first');
      if (marked(messages, 'HOLD-ONE')) {
        holdCalls += 1;
        if (holdCalls > 1) return finish('ONE done');
        await release.wait;
        return create('same.ts', '// one\n');
      }
      throw new Error('unexpected model call');
    });
    const two = new SubagentRunner(parentFor('run-two'), SESSION, 'demo');
    const one = new SubagentRunner(parentFor('run-one'), SESSION, 'demo');
    runners.push(two, one);
    const first = await two.spawn({ role: 'implementer', task: 'FIRST-TWO write same.ts', ownedFiles: ['same.ts'] });
    expect(first.helperId).toBeDefined();
    await one.spawn({ role: 'implementer', task: 'HOLD-ONE write same.ts', ownedFiles: ['same.ts'], background: true });
    await sleep(50);

    const stop = new AbortController();
    const stopped = setTimeout(() => stop.abort(), 200);
    const queued = await two.spawn({ role: 'implementer', task: 'CONTINUE-TWO write same.ts', continueFrom: first.helperId, signal: stop.signal });
    clearTimeout(stopped);
    expect(queued.summary).toContain('stopped before it started');

    release.open();
    await one.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    const again = await two.spawn({ role: 'implementer', task: 'CONTINUE-TWO again write same.ts', continueFrom: first.helperId });
    expect(again.summary).not.toContain('still running');
    expect(again.summary).toContain('TWO continued');
  });
});
