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
import { addWorktree, handOffWorktree, worktreePath } from '../worktreeManager';
import { alreadyRead } from './alreadyRead';

// The hand-over can be made to throw for one call, so the test can see what a failed save leaves behind.
vi.mock('../worktreeManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worktreeManager')>();
  return { ...actual, handOffWorktree: vi.fn(actual.handOffWorktree) };
});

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

function finishTurn(summary: string): AssistantTurn {
  return turn({ stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
}

beforeEach(() => {
  // Under the working folder: the path guard refuses writes in the system temp folder (/var on macOS).
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-helper-handoff-'));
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
  vi.mocked(handOffWorktree).mockClear();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a work package or helper that wrote files: its copy is saved before the copy is removed', () => {
  it('handOffWorktree puts what the copy changed on a branch, removes the folder, and leaves the project as it was', () => {
    const made = addWorktree(repo, 'pkg-save');
    expect(made.ok).toBe(true);
    writeFileSync(path.join(made.path, 'feature.txt'), 'package work\n');

    const handed = handOffWorktree(repo, 'pkg-save', 'codoptic/pkg-save', 'Package pkg-save: the feature');

    expect(handed).toMatchObject({ branch: 'codoptic/pkg-save', files: ['feature.txt'] });
    expect(existsSync(made.path)).toBe(false);
    expect(git(repo, ['show', 'codoptic/pkg-save:feature.txt'])).toBe('package work\n');
    expect(existsSync(path.join(repo, 'feature.txt'))).toBe(false);
  });

  it('a helper whose hand-over throws keeps its folder, and the report names where the work still is', async () => {
    const runId = 'run-handoff-fail';
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!JSON.stringify(messages).includes('WRITE-FILE')) throw new Error('unexpected model call');
      const tried = JSON.stringify(messages).includes('"toolCallId":"cf-1"');
      if (!tried) return turn({ toolCalls: [{ id: 'cf-1', name: 'create_files', input: { files: [{ path: 'feature.txt', content: 'helper work\n', reason: 'test' }] } }] });
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done-1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'wrote feature.txt' } }] });
    });
    vi.mocked(handOffWorktree).mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const parent = {
      root: repo,
      runId,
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
    const runner = new SubagentRunner(parent, SESSION, 'demo');
    try {
      const result = await runner.spawn({ role: 'implementer', task: 'WRITE-FILE add feature.txt', isolation: 'worktree' });
      expect(result.branch).toBeUndefined();
      expect(result.summary).toContain('could not be saved on a branch');
      expect(result.summary).toContain('disk full');
      const named = /still in (\S+?)\.(?:\s|$)/.exec(result.summary)?.[1];
      expect(named).toBeDefined();
      // The folder that holds the only copy of the work is still there, and it is the one named.
      expect(existsSync(named!)).toBe(true);
      expect(readFileSync(path.join(named!, 'feature.txt'), 'utf8')).toBe('helper work\n');
      expect(named).toBe(worktreePath(repo, path.basename(named!)));
    } finally {
      runner.dispose();
    }
  });

  it('a hand-over that left a secret-named file out tells the lead what was left out and where the folder is', async () => {
    const runId = 'run-handoff-secret';
    const kept = path.join(repo, '.kept-helper-folder');
    mockedTurn.mockImplementation(async () => finishTurn('wrote README.md'));
    vi.mocked(handOffWorktree).mockImplementationOnce(() => ({
      branch: 'codoptic/helper-secret',
      files: ['README.md'],
      excluded: [{ path: 'credentials.json', why: 'its name looks like a secret file' }],
      problem: `Left out, because they look like secrets: credentials.json (its name looks like a secret file). To commit one on purpose, name it in files. The folder is kept at ${kept}.`,
    }));
    const parent = {
      root: repo,
      runId,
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
    const runner = new SubagentRunner(parent, SESSION, 'demo');
    try {
      const result = await runner.spawn({ role: 'implementer', task: 'WRITE-SECRET update the readme', isolation: 'worktree' });
      expect(result.branch).toBe('codoptic/helper-secret');
      expect(result.summary).toContain('codoptic/helper-secret');
      expect(result.summary).toContain('credentials.json');
      expect(result.summary).toContain(`The folder is kept at ${kept}.`);
    } finally {
      runner.dispose();
    }
  });
});
