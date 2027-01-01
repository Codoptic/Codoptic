import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../tools/context';
import { alreadyRead } from './alreadyRead';
import { readQueue, settleQueue, runQueue, type QueueDeps } from '../mergeQueue';

// A helper's finished branch goes into the merge queue by itself. The queue merges it only when the person runs it.
// Real git in a throwaway folder and the real runner; only the model and the project checks are stubbed.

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
const NAMES = ['CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);
const green: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'passed', ran: [], cached: [], note: 'Checks pass.' }) };
let dir: string;
let repo: string;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}
function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}
function finishTurn(summary: string, success = true): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success, completedOriginalRequest: true, summary } }] });
}

/** A helper that writes note.txt with its own text, then finishes. `who` is the marker in its task. */
function writerModel(who: string, text: string, success = true) {
  return async (_session: ProviderSession, messages: unknown) => {
    const seen = JSON.stringify(messages);
    if (!seen.includes(`HELPER-${who}`)) throw new Error('unexpected model call');
    if (!seen.includes(`"toolCallId":"cf-${who}"`)) {
      return turn({ toolCalls: [{ id: `cf-${who}`, name: 'create_files', input: { files: [{ path: 'note.txt', content: text, reason: 'test' }] } }] });
    }
    return finishTurn(`wrote note.txt for ${who}`, success);
  };
}

function parentContext(): CodeAgentContext {
  return {
    root: repo,
    runId: `run-${Math.random().toString(36).slice(2)}`,
    projectId: 'p',
    sessionId: 's',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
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
  } as CodeAgentContext;
}

/** Runs one isolated helper to its end through the real runner. */
async function runHelper(task: string) {
  const runner = new SubagentRunner(parentContext(), SESSION, 'demo');
  try {
    return await runner.spawn({ role: 'implementer', task, isolation: 'worktree' });
  } finally {
    runner.dispose();
  }
}

beforeEach(() => {
  // Under the working folder: the path guard refuses writes in the system temp folder (/var on macOS).
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-helper-queue-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'README.md'), '# repo\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'base']);
  mockedTurn.mockReset();
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a finished helper branch goes into the merge queue', () => {
  it('a helper that finished with changes is queued, and the queue merges it only when run', async () => {
    mockedTurn.mockImplementation(writerModel('A', 'from A\n'));
    const result = await runHelper('HELPER-A write note');
    expect(result.branch).toMatch(/^codoptic\//);
    expect(result.summary).toContain('merge queue');
    const queued = readQueue(repo).items;
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ branch: result.branch, status: 'waiting' });
    // Queued is not merged: the project is unchanged until the queue runs.
    expect(existsSync(path.join(repo, 'note.txt'))).toBe(false);
    const ran = await runQueue(repo, 'all', green);
    expect(ran).toMatchObject({ ok: true, merged: [result.branch] });
    expect(readFileSync(path.join(repo, 'note.txt'), 'utf8')).toBe('from A\n');
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'merged' });
  });

  it('a helper that read only, or whose report is a failure, adds nothing to the queue', async () => {
    mockedTurn.mockImplementation(async () => finishTurn('read the readme only'));
    const read = await runHelper('HELPER-R look at the readme');
    expect(read.branch).toBeUndefined();
    mockedTurn.mockImplementation(writerModel('F', 'from F\n', false));
    const failed = await runHelper('HELPER-F write note');
    expect(failed.branch).toMatch(/^codoptic\//);
    expect(readQueue(repo).items).toEqual([]);
    expect(failed.summary).not.toContain('merge queue');
  });

  it('two helpers that changed the same file: the second is held with the file named, and its work is kept', async () => {
    mockedTurn.mockImplementation(writerModel('A', 'from A\n'));
    const first = await runHelper('HELPER-A write note');
    mockedTurn.mockImplementation(writerModel('B', 'from B\n'));
    const second = await runHelper('HELPER-B write note');
    expect(readQueue(repo).items.map((item) => item.branch)).toEqual([first.branch, second.branch]);
    const ran = await runQueue(repo, 'all', green);
    expect(ran).toMatchObject({ ok: true, merged: [first.branch], held: [second.branch] });
    const held = readQueue(repo).items.find((item) => item.branch === second.branch);
    expect(held).toMatchObject({ status: 'held', hold: 'conflict' });
    expect(held?.reason).toContain('note.txt');
    // Nothing of the second helper is lost: its branch still holds its own text.
    expect(git(repo, ['show', `${second.branch}:note.txt`])).toBe('from B\n');
    expect(readFileSync(path.join(repo, 'note.txt'), 'utf8')).toBe('from A\n');
  });

  it('the person\'s uncommitted change in the project folder holds the queue, and nothing is merged into it', async () => {
    mockedTurn.mockImplementation(writerModel('A', 'from A\n'));
    const result = await runHelper('HELPER-A write note');
    writeFileSync(path.join(repo, 'README.md'), '# my unsaved edit\n');
    const ran = await runQueue(repo, 'all', green);
    expect(ran).toMatchObject({ ok: true, merged: [] });
    expect(readQueue(repo).waitingFor).toContain('README.md');
    expect(existsSync(path.join(repo, 'note.txt'))).toBe(false);
    expect(readQueue(repo).items[0]).toMatchObject({ branch: result.branch, status: 'waiting' });
    expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('# my unsaved edit\n');
  });

  it('the lead is told to bring the work in itself when the task needs it, and the queue then has nothing left to merge', async () => {
    mockedTurn.mockImplementation(writerModel('A', 'from A\n'));
    const result = await runHelper('HELPER-A write note');
    expect(result.summary).toContain(`merge_branch ${result.branch}`);
    settleQueue(repo);
    expect(readQueue(repo).items[0]?.status).toBe('waiting');
    // Merged outside the queue, as the agent or a person in a terminal does it.
    git(repo, ['merge', '--no-edit', '--no-ff', result.branch!]);
    const head = git(repo, ['rev-parse', 'HEAD']);
    expect(await runQueue(repo, 'all', green)).toMatchObject({ ok: true, merged: [] });
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'merged', reason: 'Already in main.' });
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
  });

  it('a restart in the middle neither merges a branch twice nor forgets one', async () => {
    mockedTurn.mockImplementation(writerModel('A', 'from A\n'));
    const first = await runHelper('HELPER-A write note');
    mockedTurn.mockImplementation(writerModel('B', 'from B\n'));
    const second = await runHelper('HELPER-B write note');
    // One copy merged, then the app restarts before the second is looked at.
    await runQueue(repo, 'next', green);
    // Same process state gone: a fresh module load reads the saved queue from disk.
    vi.resetModules();
    const fresh = await import('../mergeQueue');
    const afterRestart = fresh.readQueue(repo).items;
    expect(afterRestart.find((item) => item.branch === first.branch)?.status).toBe('merged');
    expect(afterRestart.find((item) => item.branch === second.branch)?.status).toBe('waiting');
    await fresh.runQueue(repo, 'all', green);
    await fresh.runQueue(repo, 'all', green);
    const mergesOf = git(repo, ['log', '--merges', '--oneline']).split('\n').filter((line) => line.includes(first.branch!));
    expect(mergesOf).toHaveLength(1);
    expect(readQueue(repo).items.find((item) => item.branch === second.branch)?.status).toBe('held');
  });
});
