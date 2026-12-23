// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';

// Parity build, helper isolation (Claude Code subagent `tools`, `disallowedTools` and `isolation: worktree`).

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
const session = { id: 'openai' as const, model: 'test', apiKey: '' };
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const finish = (summary = 'done') => turn({ stopReason: 'end_turn', toolCalls: [{ id: 'fin', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });

let repo: string;
let stateDir: string;
let savedState: string | undefined;

function git(args: string[], cwd = repo) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { code: result.status, out: `${result.stdout}${result.stderr}`.trim() };
}

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-helper-iso-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-iso-state-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = stateDir;
  mockedTurn.mockReset();
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  await writeFile(path.join(repo, 'base.txt'), 'base\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function parent(overrides: Partial<CodeAgentContext> = {}): CodeAgentContext {
  return {
    root: repo, runId: 'run-iso', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), ...overrides,
  } as unknown as CodeAgentContext;
}

describe('disallowedTools', () => {
  it('removes a tool from a helper even when its role would allow it, and refuses the call at dispatch', async () => {
    const offered: string[][] = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      offered.push(((args[2] as Array<{ name: string }> | undefined) ?? []).map((tool) => tool.name));
      return offered.length === 1
        ? turn({ toolCalls: [{ id: 'w', name: 'create_files', input: { files: [{ path: 'nope.txt', content: 'x', reason: 't' }] } }] })
        : finish();
    });
    await new SubagentRunner(parent(), session, 'demo').spawn({ role: 'implementer', task: 'write', readOnly: false, disallowedTools: ['create_files', 'run_command'] });
    expect(existsSync(path.join(repo, 'nope.txt'))).toBe(false);
    expect(offered[0]?.length).toBeGreaterThan(0);
    expect(offered[0]).not.toContain('create_files');
    expect(offered[0]).not.toContain('run_command');
    expect(offered[0]).toContain('attempt_completion');
  });

  it('never removes attempt_completion, so a helper can always finish', async () => {
    mockedTurn.mockResolvedValue(finish('ok'));
    const result = await new SubagentRunner(parent(), session, 'demo').spawn({ role: 'explorer', task: 'look', disallowedTools: ['attempt_completion'] });
    expect(result.success).toBe(true);
    expect(result.summary).toBe('ok');
  });
});

describe('isolation: worktree', () => {
  it('works on its own copy of the last commit, leaves the parent tree alone, and hands back a branch', async () => {
    await writeFile(path.join(repo, 'dirty.txt'), 'uncommitted in the parent\n');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'w', name: 'create_files', input: { files: [{ path: 'helper.txt', content: 'from the helper\n', reason: 'add' }] } }] }))
      .mockResolvedValue(finish('Added helper.txt'));
    const parentCtx = parent();
    const result = await new SubagentRunner(parentCtx, session, 'demo').spawn({ role: 'implementer', task: 'add helper.txt', readOnly: false, isolation: 'worktree' });
    expect(result.success).toBe(true);
    // The parent's tree is untouched, and the parent does not think it changed anything.
    expect(existsSync(path.join(repo, 'helper.txt'))).toBe(false);
    expect(await readFile(path.join(repo, 'dirty.txt'), 'utf8')).toBe('uncommitted in the parent\n');
    expect(parentCtx.ledger.size).toBe(0);
    // The work is on a branch, with the file in it.
    expect(result.branch).toMatch(/^codoptic\/helper-/);
    expect(git(['show', `${result.branch}:helper.txt`]).out).toBe('from the helper');
    expect(result.changedFiles).toEqual(['helper.txt']);
    expect(result.summary).toContain(result.branch!);
    expect(result.summary).toMatch(/last commit/);
    expect(result.summary).toMatch(/git merge /);
    // The folder is gone, and no worktree is left registered.
    expect(git(['worktree', 'list']).out.split('\n')).toHaveLength(1);
  });

  it('leaves no branch or folder behind when the helper changed nothing', async () => {
    mockedTurn.mockResolvedValue(finish('Nothing to change.'));
    const result = await new SubagentRunner(parent(), session, 'demo').spawn({ role: 'implementer', task: 'look', readOnly: false, isolation: 'worktree' });
    expect(result.success).toBe(true);
    expect(result.branch).toBeUndefined();
    expect(git(['branch', '--list', 'codoptic/*']).out).toBe('');
    expect(git(['worktree', 'list']).out.split('\n')).toHaveLength(1);
  });

  it('says why when there is no git repository to make a worktree from', async () => {
    const plain = await mkdtemp(path.join(process.cwd(), '.tmp-helper-iso-plain-'));
    try {
      const result = await new SubagentRunner(parent({ root: plain }), session, 'demo').spawn({ role: 'implementer', task: 'x', readOnly: false, isolation: 'worktree' });
      expect(result.success).toBe(false);
      expect(result.summary).toMatch(/isolation "worktree" needs a git repository with at least one commit/);
      expect(mockedTurn).not.toHaveBeenCalled();
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it('does not make a worktree for a read-only helper', async () => {
    mockedTurn.mockResolvedValue(finish('looked'));
    const result = await new SubagentRunner(parent(), session, 'demo').spawn({ role: 'explorer', task: 'look', isolation: 'worktree' });
    expect(result.success).toBe(true);
    expect(git(['worktree', 'list']).out.split('\n')).toHaveLength(1);
    expect(result.branch).toBeUndefined();
  });

  it('is offered by spawn_subagent, with disallowedTools, and passed through', async () => {
    const { CODE_MODE_TOOL_SPECS } = await import('../toolExecutor');
    const spec = CODE_MODE_TOOL_SPECS.find((item) => item.name === 'spawn_subagent');
    const props = (spec?.inputSchema as { properties: Record<string, unknown> }).properties;
    expect(props.isolation).toMatchObject({ enum: ['worktree'] });
    expect(props.disallowedTools).toBeDefined();
    const seen: unknown[] = [];
    const ctx = parent({ spawnSubagent: async (request) => { seen.push(request); return { role: request.role, summary: 'ok', success: true, toolCalls: 1 }; } });
    await new ToolExecutor().execute({ id: 'x', name: 'spawn_subagent', input: { role: 'implementer', task: 't', isolation: 'worktree', disallowedTools: ['run_command', 5] } }, ctx);
    expect(seen[0]).toMatchObject({ isolation: 'worktree', disallowedTools: ['run_command'] });
    // Without isolation the model is not offered an implementer, so nothing is spawned.
    const refused = await new ToolExecutor().execute({ id: 'y', name: 'spawn_subagent', input: { role: 'implementer', task: 't', isolation: 'moon' } }, ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/implementer needs files, the paths it writes, or isolation "worktree"/);
    expect(seen).toHaveLength(1);
    await new ToolExecutor().execute({ id: 'z', name: 'spawn_subagent', input: { role: 'explorer', task: 't', isolation: 'moon' } }, ctx);
    expect((seen[1] as { isolation?: string }).isolation).toBeUndefined();
  });
});
