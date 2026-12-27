import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-shared-files-'));
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  await rm(tmpDir, { recursive: true, force: true });
});

function parentFor(runId: string): CodeAgentContext {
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
  };
}

function runnerFor(runId: string): SubagentRunner {
  const runner = new SubagentRunner(parentFor(runId), SESSION, 'demo');
  runners.push(runner);
  return runner;
}

describe('a file another run or helper is writing (F2)', () => {
  it('makes a second run wait for the file, tells who holds it, and keeps the first run content', async () => {
    const release = gate();
    let oneCalls = 0;
    let lateFirstMessage = '';
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HOLD-ONE')) {
        oneCalls += 1;
        if (oneCalls === 1) {
          await release.wait;
          return create('same.ts', '// written by run one\n');
        }
        return finish('ONE wrote same.ts');
      }
      if (marked(messages, 'LATE-TWO')) {
        lateFirstMessage = JSON.stringify(messages);
        return finish('TWO found the file already there');
      }
      throw new Error('unexpected model call');
    });
    const one = runnerFor('run-one');
    const two = runnerFor('run-two');
    await one.spawn({ role: 'implementer', task: 'HOLD-ONE write same.ts', ownedFiles: ['same.ts'], background: true });
    const lateStart = await two.spawn({ role: 'implementer', task: 'LATE-TWO write same.ts', ownedFiles: ['same.ts'], background: true });
    await sleep(150);

    // The second run's writer has not started: it waits for the file while the first run holds it.
    expect(lateStart.success).toBe(true);
    expect(mockedTurn.mock.calls.filter(([, messages]) => marked(messages, 'LATE-TWO'))).toHaveLength(0);

    release.open();
    const [oneDone, twoDone] = await Promise.all([one.wait(undefined, { mode: 'all', timeoutMs: 5000 }), two.wait(undefined, { mode: 'all', timeoutMs: 5000 })]);
    expect(oneDone.text).toContain('ONE wrote same.ts');
    expect(twoDone.text).toContain('TWO found the file already there');
    // The second writer was told the file was already written, so it checks its subtask against it.
    expect(lateFirstMessage).toContain('already exist');
    expect(await readFile(path.join(tmpDir, 'same.ts'), 'utf8')).toBe('// written by run one\n');
  });

  it('refuses a main agent edit of a file another run holds, and names that run', async () => {
    const release = gate();
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'HOLD-ONE')) {
        await release.wait;
        return finish('ONE done');
      }
      throw new Error('unexpected model call');
    });
    const one = runnerFor('run-one');
    await one.spawn({ role: 'implementer', task: 'HOLD-ONE write same.ts', ownedFiles: ['same.ts'], background: true });
    await sleep(50);
    // A runner sets the parent's file check when it is built, as it does for the main agent of a run.
    const other = parentFor('run-two');
    runners.push(new SubagentRunner(other, SESSION, 'demo'));
    const refusal = other.heldByHelper?.('same.ts');
    expect(refusal).toBeDefined();
    expect(refusal).toContain('run-one');
    release.open();
    await one.wait(undefined, { mode: 'all', timeoutMs: 5000 });
    expect(other.heldByHelper?.('same.ts')).toBeUndefined();
  });
});
