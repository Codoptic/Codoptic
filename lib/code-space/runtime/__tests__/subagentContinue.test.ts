import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { removeRetainedHelpersOf } from '../helperRetain';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import type { ToolHost } from '../tools/host';
import { spawnSubagentTool } from '../tools/planTools';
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

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

function finish(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}

function edit(file: string, search: string, replace: string): AssistantTurn {
  return turn({ toolCalls: [{ id: `edit-${replace}`, name: 'edit_file', input: { edits: [{ path: file, search, replace, reason: 'test' }] } }] });
}

function read(file: string): AssistantTurn {
  return turn({ toolCalls: [{ id: `read-${file}`, name: 'read_file', input: { path: file } }] });
}

let tmpDir: string;
let runtimeEvents: Array<{ type: string; payload: unknown }>;
let runSeq = 0;

beforeEach(async () => {
  // Helpers stay with their conversation, and every test here uses the same one.
  removeRetainedHelpersOf(['sess-1']);
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-subagent-continue-'));
  runtimeEvents = [];
  runSeq += 1;
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(signal?: AbortSignal): CodeAgentContext {
  return {
    root: tmpDir,
    runId: `run-${runSeq}`,
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async (type, payload) => {
      runtimeEvents.push({ type, payload });
    },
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

function runnerFor(parent: CodeAgentContext): SubagentRunner {
  return new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
}

/** The messages the model saw on its nth call, as text (the thread is shared, so later calls show earlier content too). */
function seenOnCall(index: number): string {
  return JSON.stringify(mockedTurn.mock.calls[index]?.[1] ?? []);
}

describe('continuing a finished helper', () => {
  it('reports the helper id in its result and goes on with the same conversation', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(read('src.ts'))
      .mockResolvedValueOnce(finish('src.ts exports x.'))
      .mockResolvedValueOnce(finish('Checked y as well.'));

    const runner = runnerFor(makeParent());
    const first = await runner.spawn({ role: 'explorer', task: 'Inspect src.ts' });
    expect(first.helperId).toBe('h1');

    const second = await runner.spawn({ role: 'explorer', task: 'Now check the exports of other.ts', continueFrom: 'h1' });
    expect(second.success).toBe(true);
    expect(second.helperId).toBe('h1');
    expect(second.summary).toBe('Checked y as well.');
    // The earlier read is still in the conversation the continued helper sees, so it need not read the file again.
    expect(seenOnCall(2)).toContain('export const x = 1;');
    expect(seenOnCall(2)).toContain('Inspect src.ts');
    expect(seenOnCall(2)).toContain('New subtask');
  });

  it('keeps the role, tools and write access of the original helper', async () => {
    mockedTurn.mockResolvedValue(finish('done'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'look' });
    const continued = await runner.spawn({ role: 'implementer', ownedFiles: ['x.ts'], task: 'now edit it', continueFrom: 'h1' });
    expect(continued.success).toBe(true);
    const tools = mockedTurn.mock.calls[1]?.[2].map((tool) => tool.name) ?? [];
    expect(tools).not.toContain('edit_file');
    expect(tools).not.toContain('create_files');
    expect(tools).not.toContain('run_command');
  });

  it('tells the helper which files it read have changed on disk, and refuses an edit from the old read', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(read('src.ts'))
      .mockResolvedValueOnce(edit('src.ts', 'x = 1', 'x = 3'))
      .mockResolvedValueOnce(finish('bumped x'))
      // The continued helper, after the file changed outside its reads:
      .mockResolvedValueOnce(edit('src.ts', 'x = 3', 'x = 2'))
      .mockResolvedValueOnce(finish('stopped'))
      .mockResolvedValue(finish('again'));

    const runner = runnerFor(makeParent());
    const first = await runner.spawn({ role: 'implementer', ownedFiles: ['src.ts'], task: 'read src.ts and bump x' });
    expect(first.success).toBe(true);
    expect(first.helperId).toBe('h1');

    // Someone else changes the file between the helper's runs.
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 9;\n', 'utf8');
    const continued = await runner.spawn({ role: 'implementer', task: 'bump x again', continueFrom: 'h1' });

    // The changed-file note reaches the continued helper's first call; the refused edit is in the thread after it.
    expect(mockedTurn.mock.calls.some((call) => JSON.stringify(call[1]).includes('Changed: src.ts'))).toBe(true);
    expect(JSON.stringify(mockedTurn.mock.calls.at(-1)?.[1] ?? [])).toContain('STALE_FILE src.ts');
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('export const x = 9;\n');
    expect(continued.success).toBe(true);
  });

  it('says none of its files changed when none did', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    mockedTurn.mockResolvedValueOnce(read('src.ts')).mockResolvedValueOnce(finish('read')).mockResolvedValueOnce(finish('again'));
    const runner = runnerFor(makeParent());
    await runner.spawn({ role: 'explorer', task: 'read' });
    await runner.spawn({ role: 'explorer', task: 'again', continueFrom: 'h1' });
    expect(seenOnCall(2)).toContain('None of the files you read has changed');
  });

  it('refuses a continuation of a helper that is still running, and runs the second one never', async () => {
    mockedTurn.mockResolvedValueOnce(finish('first'));
    const runner = runnerFor(makeParent());
    const first = await runner.spawn({ role: 'explorer', task: 'A' });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mockedTurn.mockImplementationOnce(async () => {
      await gate;
      return finish('later');
    });
    const running = runner.spawn({ role: 'explorer', task: 'B', continueFrom: first.helperId });
    const duplicate = await runner.spawn({ role: 'explorer', task: 'C', continueFrom: first.helperId });
    release();
    const done = await running;

    expect(duplicate.success).toBe(false);
    expect(duplicate.summary).toMatch(/still running or already being continued/);
    expect(done.success).toBe(true);
    expect(mockedTurn).toHaveBeenCalledTimes(2);
  });

  it('refuses a helper that another agent started', async () => {
    mockedTurn.mockResolvedValueOnce(finish('first'));
    const runner = runnerFor(makeParent());
    const first = await runner.spawn({ role: 'explorer', task: 'A' });
    const other = await runner.spawn({ role: 'explorer', task: 'B', continueFrom: first.helperId, callerId: 'h7' });
    expect(other.success).toBe(false);
    expect(other.summary).toMatch(/started by another agent/);
    expect(mockedTurn).toHaveBeenCalledTimes(1);
  });

  it('refuses unknown ids and says so, and stops when the run is stopped', async () => {
    const controller = new AbortController();
    mockedTurn.mockResolvedValueOnce(finish('first'));
    const runner = runnerFor(makeParent(controller.signal));
    const unknown = await runner.spawn({ role: 'explorer', task: 'x', continueFrom: 'h99' });
    expect(unknown.success).toBe(false);
    expect(unknown.summary).toMatch(/No helper "h99"/);

    const first = await runner.spawn({ role: 'explorer', task: 'A' });
    controller.abort();
    const stopped = await runner.spawn({ role: 'explorer', task: 'B', continueFrom: first.helperId });
    expect(stopped.success).toBe(false);
    expect(stopped.summary).toMatch(/run was stopped/);
    expect(mockedTurn).toHaveBeenCalledTimes(1);
  });

  it('goes on with a finished helper after a restart', async () => {
    const state = path.join(tmpDir, 'state');
    const saved = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = state;
    try {
      await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
      mockedTurn
        .mockResolvedValueOnce(read('src.ts'))
        .mockResolvedValueOnce(finish('src.ts exports x.'))
        .mockResolvedValueOnce(finish('Checked y as well.'));
      const first = runnerFor(makeParent());
      expect((await first.spawn({ role: 'explorer', task: 'Inspect src.ts' })).helperId).toBe('h1');
      first.dispose();
      const again = runnerFor(makeParent());
      const continued = await again.spawn({ role: 'explorer', task: 'Now check the exports of other.ts', continueFrom: 'h1' });
      expect(continued.success).toBe(true);
      expect(continued.helperId).toBe('h1');
      expect(seenOnCall(2)).toContain('export const x = 1;');
      expect(seenOnCall(2)).toContain('Inspect src.ts');
    } finally {
      if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = saved;
    }
  });

  it('keeps every helper of a large swarm, so the first can still be continued', async () => {
    mockedTurn.mockResolvedValue(finish('done'));
    const runner = runnerFor(makeParent());
    for (let index = 0; index < 100; index += 1) expect((await runner.spawn({ role: 'explorer', task: `task ${index}` })).success).toBe(true);
    expect((await runner.spawn({ role: 'explorer', task: 'again', continueFrom: 'h1' })).success).toBe(true);
  });

});

describe('spawn_subagent with continue', () => {
  function ctxWith(spawnSubagent: CodeAgentContext['spawnSubagent']): CodeAgentContext {
    return { spawnSubagent } as unknown as CodeAgentContext;
  }

  it('passes only the id and the new task to the runner, and names the id in the result', async () => {
    const spawnSubagent = vi.fn(async () => ({ role: 'helper', summary: 'more', success: true, toolCalls: 2, helperId: 'h3' }));
    const result = await spawnSubagentTool({} as ToolHost, {
      id: 'c1',
      name: 'spawn_subagent',
      input: { continue: 'h3', task: 'check more', role: 'implementer', files: ['x.ts'], readOnly: false },
    }, ctxWith(spawnSubagent));

    expect(spawnSubagent).toHaveBeenCalledWith({ role: '', task: 'check more', continueFrom: 'h3', maxToolCalls: undefined });
    expect(result.content).toContain('Id h3; continue it with spawn_subagent {continue: "h3", task}');
    expect(result.isError).toBeFalsy();
  });

  it('needs a task to continue a helper', async () => {
    const spawnSubagent = vi.fn();
    const result = await spawnSubagentTool({} as ToolHost, { id: 'c2', name: 'spawn_subagent', input: { continue: 'h3' } }, ctxWith(spawnSubagent));
    expect(result.isError).toBe(true);
    expect(spawnSubagent).not.toHaveBeenCalled();
  });
});
