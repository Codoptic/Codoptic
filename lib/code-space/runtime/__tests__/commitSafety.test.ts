import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { planCommit } from '../commitSafety';
import { addWorktree, commitWorktree } from '../worktreeManager';
import { claimAsRun } from './conversationFixtures';

// Real git in temp folders. A secret-looking file is never committed by accident: it is named back, and only an explicit list commits it.
const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';
let repo: string;
let stateDir: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const lastCommitFiles = () => git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();

function ctxFor(root: string): CodeAgentContext {
  return {
    root, runId: 'run-commit', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), signal: undefined,
  } as unknown as CodeAgentContext;
}
const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-1`, name, input });

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'commit-safety-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  repo = await mkdtemp(path.join(os.tmpdir(), 'commit-safety-'));
  git(repo, 'init', '-q', '-b', 'main');
  await mkdir(path.join(repo, 'src'), { recursive: true });
  await writeFile(path.join(repo, 'src', 'app.ts'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  // Changes a run would leave behind: real code, plus files that must not be committed.
  await writeFile(path.join(repo, 'src', 'app.ts'), 'export const a = 2;\n');
  await writeFile(path.join(repo, 'src', 'new.ts'), 'export const b = 1;\n');
  await writeFile(path.join(repo, '.env'), 'DATABASE_URL=postgres://x\n');
  await writeFile(path.join(repo, 'id_rsa'), 'not really a key\n');
  await writeFile(path.join(repo, 'notes.txt'), `aws key ${AWS_KEY}\n`);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

describe('planCommit', () => {
  it('leaves out secret-looking names and credential content, and names each one', () => {
    const plan = planCommit(repo);
    expect(plan.files.sort()).toEqual(['src/app.ts', 'src/new.ts']);
    const reasons = Object.fromEntries(plan.excluded.map((item) => [item.path, item.why]));
    expect(reasons['.env']).toMatch(/secret file/);
    expect(reasons['id_rsa']).toMatch(/secret file/);
    expect(reasons['notes.txt']).toMatch(/credential/);
  });

  it('takes an explicit list as given, secret-looking files included', () => {
    const plan = planCommit(repo, { explicit: ['.env'] });
    expect(plan.files).toEqual(['.env']);
    expect(plan.excluded).toEqual([]);
  });
});

describe('git_commit', () => {
  it('commits the code and leaves the secrets out, naming them in the result', async () => {
    const ctx = ctxFor(repo);
    claimAsRun(ctx, repo, ['src/app.ts', 'src/new.ts', '.env', 'id_rsa', 'notes.txt']);
    const result = await new ToolExecutor().execute(call('git_commit', { message: 'work' }), ctx);
    expect(result.isError).toBeFalsy();
    expect(lastCommitFiles()).toEqual(['src/app.ts', 'src/new.ts']);
    expect(result.content).toMatch(/Left out, because they look like secrets/);
    expect(result.content).toMatch(/\.env/);
    // The secrets are still there, untouched and uncommitted.
    expect(git(repo, 'status', '--porcelain')).toMatch(/\.env/);
  });

  it('commits a secret-looking file when the caller names it', async () => {
    const result = await new ToolExecutor().execute(call('git_commit', { message: 'config', files: ['.env'] }), ctxFor(repo));
    expect(result.isError).toBeFalsy();
    expect(lastCommitFiles()).toEqual(['.env']);
  });

  it('refuses a file name that looks like an option', async () => {
    const result = await new ToolExecutor().execute(call('git_commit', { message: 'x', files: ['--all'] }), ctxFor(repo));
    expect(result.isError).toBe(true);
  });
});

describe('worktree commits', () => {
  it('commitWorktree says so when git cannot look, instead of finding nothing to save', () => {
    const made = commitWorktree('/nowhere/at/all', 'helper work');
    expect(made.committed).toBe(false);
    expect(made.problem).toContain('could not list the changes');
  });

  it('commitWorktree leaves out secret files and reports them', () => {
    const made = addWorktree(repo, 'safety-helper');
    expect(made.ok).toBe(true);
    execFileSync('sh', ['-c', `printf 'x\\n' > "${made.path}/src/helper.ts" && printf 'TOKEN=1\\n' > "${made.path}/.env"`]);
    const result = commitWorktree(made.path, 'helper work');
    expect(result.committed).toBe(true);
    expect(result.excluded.map((item) => item.path)).toEqual(['.env']);
    expect(git(made.path, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n')).toEqual(['src/helper.ts']);
    git(repo, 'worktree', 'remove', '--force', made.path);
  });
});
