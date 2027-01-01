import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { claimAsRun } from './conversationFixtures';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AutonomyLevel } from '@/lib/code-space/domain';

const execFileAsync = promisify(execFile);

let tmpDir: string;
let extraDirs: string[] = [];

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-vcs-'));
  await git(tmpDir, 'init', '-q');
  // Identity and signing are set on this throwaway repo only, never globally.
  await git(tmpDir, 'config', 'user.email', 'vcs-test@example.invalid');
  await git(tmpDir, 'config', 'user.name', 'VCS Test');
  await git(tmpDir, 'config', 'commit.gpgsign', 'false');
  await writeFile(path.join(tmpDir, 'tracked.txt'), 'one\n', 'utf8');
  await git(tmpDir, 'add', '-A');
  await git(tmpDir, 'commit', '-q', '-m', 'initial');
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await Promise.all(extraDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  extraDirs = [];
});

function makeContext(
  root: string,
  autonomy: AutonomyLevel,
  signal?: AbortSignal,
): CodeAgentContext {
  return {
    root,
    runId: 'run-vcs',
    projectId: 'proj-vcs',
    sessionId: 'sess-vcs',
    autonomy,
    emit: () => {},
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
    signal,
  };
}

function call(name: string, input: Record<string, unknown>): ToolCall {
  return { id: `${name}-1`, name, input };
}

const headSubject = () => git(tmpDir, 'log', '-1', '--format=%s');
const commitCount = () => git(tmpDir, 'rev-list', '--count', 'HEAD');
const porcelain = () => git(tmpDir, 'status', '--porcelain');

describe('vcsTools.gitCommit (dispatched through ToolExecutor)', () => {
  it('commits an untracked file and leaves the tree clean', async () => {
    await writeFile(path.join(tmpDir, 'new.txt'), 'hello\n', 'utf8');
    const ctx = makeContext(tmpDir, 'full_access_local');
    claimAsRun(ctx, tmpDir, ['new.txt']);
    const result = await new ToolExecutor().execute(call('git_commit', { message: 'add new file' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(await headSubject()).toBe('add new file');
    expect(await git(tmpDir, 'show', '--name-only', '--format=', 'HEAD')).toBe('new.txt');
    expect(await porcelain()).toBe('');
  });

  it('commits a modified tracked file', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'two\n', 'utf8');
    const ctx = makeContext(tmpDir, 'full_access_local');
    claimAsRun(ctx, tmpDir, ['tracked.txt']);
    const result = await new ToolExecutor().execute(call('git_commit', { message: 'update tracked' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(await headSubject()).toBe('update tracked');
    expect(await git(tmpDir, 'show', 'HEAD:tracked.txt')).toBe('two');
    expect(await porcelain()).toBe('');
  });

  it('reports an error and creates no commit when the tree is clean', async () => {
    const before = await commitCount();
    const result = await new ToolExecutor().execute(
      call('git_commit', { message: 'nothing here' }),
      makeContext(tmpDir, 'full_access_local'),
    );

    expect(result.isError).toBe(true);
    expect(await commitCount()).toBe(before);
    expect(await headSubject()).toBe('initial');
  });

  it('asks for a Conventional Commits message when recent commits use that style', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'two\n', 'utf8');
    await git(tmpDir, 'commit', '-q', '-am', 'fix: first');
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'three\n', 'utf8');
    await git(tmpDir, 'commit', '-q', '-am', 'fix: second');
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'four\n', 'utf8');
    await git(tmpDir, 'commit', '-q', '-am', 'feat: third');
    await writeFile(path.join(tmpDir, 'new.txt'), 'hello\n', 'utf8');
    const ctx = makeContext(tmpDir, 'full_access_local');
    claimAsRun(ctx, tmpDir, ['new.txt']);
    const before = await commitCount();
    const refused = await new ToolExecutor().execute(call('git_commit', { message: 'add new file' }), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/Conventional Commits/);
    expect(await commitCount()).toBe(before);
    expect(await porcelain()).toContain('new.txt');
    const kept = await new ToolExecutor().execute(call('git_commit', { message: 'feat: add new file' }), ctx);
    expect(kept.isError).toBeFalsy();
    expect(await headSubject()).toBe('feat: add new file');
  });

  it('rejects a missing message without touching git', async () => {
    await writeFile(path.join(tmpDir, 'new.txt'), 'hello\n', 'utf8');
    const result = await new ToolExecutor().execute(
      call('git_commit', {}),
      makeContext(tmpDir, 'full_access_local'),
    );

    expect(result).toEqual({ content: 'git_commit requires message.', isError: true });
    expect(await porcelain()).toBe('?? new.txt');
  });

  it('is blocked under suggest_only before any git add runs', async () => {
    await writeFile(path.join(tmpDir, 'new.txt'), 'hello\n', 'utf8');
    const before = await commitCount();
    const result = await new ToolExecutor().execute(
      call('git_commit', { message: 'should not land' }),
      makeContext(tmpDir, 'suggest_only'),
    );

    expect(result.isError).toBe(true);
    expect(await commitCount()).toBe(before);
    // Gating happens before `git add -A`, so the untracked file is still untracked.
    expect(await porcelain()).toBe('?? new.txt');
  });

  it('parks for approval and does not commit when the run is already aborted', async () => {
    await writeFile(path.join(tmpDir, 'new.txt'), 'hello\n', 'utf8');
    const before = await commitCount();
    const controller = new AbortController();
    controller.abort();
    // approval_required parks the call; an aborted run ends the wait without approval.
    await new ToolExecutor()
      .execute(call('git_commit', { message: 'parked' }), makeContext(tmpDir, 'approval_required', controller.signal))
      .catch(() => undefined);

    expect(await commitCount()).toBe(before);
    expect(await porcelain()).toBe('?? new.txt');
  });

  it('returns a non-throwing message outside a git repository', async () => {
    // A temp dir under the project would sit inside this repo, so use the OS temp dir here.
    const outside = await mkdtemp(path.join(os.tmpdir(), 'vcs-nogit-'));
    extraDirs.push(outside);
    await writeFile(path.join(outside, 'a.txt'), 'x\n', 'utf8');

    const result = await new ToolExecutor().execute(
      call('git_commit', { message: 'no repo' }),
      makeContext(outside, 'full_access_local'),
    );

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/not a git repository/);
  });

  it('waits for approval before committing under auto_safe_tools, and commits nothing without it (audit Phase 0)', async () => {
    await writeFile(path.join(tmpDir, 'pending.txt'), 'not yet\n', 'utf8');
    // No one is present to approve: an aborted signal ends the wait exactly as Stop does.
    await expect(
      new ToolExecutor().execute(call('git_commit', { message: 'should wait' }), makeContext(tmpDir, 'auto_safe_tools', AbortSignal.abort())),
    ).rejects.toThrow(/abort/i);
    expect(await git(tmpDir, 'log', '--oneline')).not.toContain('should wait');
    expect(await git(tmpDir, 'status', '--porcelain')).toContain('pending.txt');
  });
});

describe('git_blame, git_log, git_show and worktree_list (dispatched through ToolExecutor)', () => {
  it('names who last changed a tracked line', async () => {
    const result = await new ToolExecutor().execute(
      call('git_blame', { path: 'tracked.txt' }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/VCS Test/);
    expect(result.content).toMatch(/one/);
  });

  it('limits blame to the lines asked for', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'one\ntwo\nthree\n', 'utf8');
    await git(tmpDir, 'add', '-A');
    await git(tmpDir, 'commit', '-q', '-m', 'three lines');
    const result = await new ToolExecutor().execute(
      call('git_blame', { path: 'tracked.txt', start_line: 2, end_line: 2 }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/two/);
    expect(result.content).not.toMatch(/three/);
  });

  it('refuses a path outside the project and a secret file', async () => {
    const outside = await new ToolExecutor().execute(
      call('git_blame', { path: '../tracked.txt' }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(outside.isError).toBe(true);
    await writeFile(path.join(tmpDir, '.env'), 'SECRET=1\n', 'utf8');
    const secret = await new ToolExecutor().execute(
      call('git_blame', { path: '.env' }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(secret.isError).toBe(true);
    expect(secret.content).toMatch(/secret/i);
  });

  it('lists recent commits, optionally for one file', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'two\n', 'utf8');
    await git(tmpDir, 'add', '-A');
    await git(tmpDir, 'commit', '-q', '-m', 'second change');
    const all = await new ToolExecutor().execute(call('git_log', { limit: 5 }), makeContext(tmpDir, 'full_access_local'));
    expect(all.isError).toBeFalsy();
    expect(all.content).toMatch(/second change/);
    expect(all.content).toMatch(/initial/);
    const one = await new ToolExecutor().execute(
      call('git_log', { path: 'tracked.txt', limit: 5 }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(one.isError).toBeFalsy();
    expect(one.content).toMatch(/second change/);
  });

  it('says so when the workspace is not a git repository', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'vcs-nogit-blame-'));
    extraDirs.push(outside);
    await writeFile(path.join(outside, 'a.txt'), 'x\n', 'utf8');
    const blame = await new ToolExecutor().execute(call('git_blame', { path: 'a.txt' }), makeContext(outside, 'full_access_local'));
    const log = await new ToolExecutor().execute(call('git_log', {}), makeContext(outside, 'full_access_local'));
    expect(blame.isError).toBe(true);
    expect(log.isError).toBe(true);
    expect(blame.content).toMatch(/not a git repository/);
    expect(log.content).toMatch(/not a git repository/);
  });

  it('shows a commit, optionally for one file', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'two\n', 'utf8');
    await git(tmpDir, 'add', '-A');
    await git(tmpDir, 'commit', '-q', '-m', 'second change');
    const all = await new ToolExecutor().execute(call('git_show', {}), makeContext(tmpDir, 'full_access_local'));
    expect(all.isError).toBeFalsy();
    expect(all.content).toMatch(/second change/);
    expect(all.content).toMatch(/two/);
    const one = await new ToolExecutor().execute(
      call('git_show', { path: 'tracked.txt' }),
      makeContext(tmpDir, 'full_access_local'),
    );
    expect(one.isError).toBeFalsy();
    expect(one.content).toMatch(/two/);
  });

  it('refuses git_show of a secret path, a path outside the project, and a flag-shaped ref', async () => {
    await writeFile(path.join(tmpDir, '.env'), 'SECRET=1\n', 'utf8');
    const secret = await new ToolExecutor().execute(call('git_show', { path: '.env' }), makeContext(tmpDir, 'full_access_local'));
    expect(secret.isError).toBe(true);
    expect(secret.content).toMatch(/secret/i);
    const outside = await new ToolExecutor().execute(call('git_show', { path: '../tracked.txt' }), makeContext(tmpDir, 'full_access_local'));
    expect(outside.isError).toBe(true);
    const flag = await new ToolExecutor().execute(call('git_show', { ref: '--output=/tmp/x' }), makeContext(tmpDir, 'full_access_local'));
    expect(flag.isError).toBe(true);
  });

  it('refuses an unscoped git_show when the commit holds a secret file', async () => {
    await writeFile(path.join(tmpDir, '.env'), 'SECRET=1\n', 'utf8');
    await git(tmpDir, 'add', '-f', '.env');
    await git(tmpDir, 'commit', '-q', '-m', 'secret file');
    const shown = await new ToolExecutor().execute(call('git_show', {}), makeContext(tmpDir, 'full_access_local'));
    expect(shown.isError).toBe(true);
    expect(shown.content).toMatch(/secret/i);
  });

  it('still refuses an unscoped git_show when the secret file is named after the usual output clip', async () => {
    await mkdir(path.join(tmpDir, 'bulk'), { recursive: true });
    for (let i = 0; i < 1800; i += 1) {
      await writeFile(path.join(tmpDir, 'bulk', `file-${String(i).padStart(4, '0')}.txt`), 'x\n', 'utf8');
    }
    await writeFile(path.join(tmpDir, '.env'), 'SECRET=1\n', 'utf8');
    await git(tmpDir, 'add', '-A');
    await git(tmpDir, 'add', '-f', '.env');
    await git(tmpDir, 'commit', '-q', '-m', 'many files and a secret');
    const shown = await new ToolExecutor().execute(call('git_show', {}), makeContext(tmpDir, 'full_access_local'));
    expect(shown.isError).toBe(true);
    expect(shown.content).toMatch(/secret/i);
  });

  it('lists the worktrees of the repository', async () => {
    const listed = await new ToolExecutor().execute(call('worktree_list', {}), makeContext(tmpDir, 'full_access_local'));
    expect(listed.isError).toBeFalsy();
    expect(listed.content).toMatch(/worktree /);
  });
});

describe('worktree_create and worktree_remove (dispatched through ToolExecutor)', () => {
  it('makes a worktree, lists it, and removes it', async () => {
    const made = await new ToolExecutor().execute(call('worktree_create', { id: 'agent-copy' }), makeContext(tmpDir, 'full_access_local'));
    expect(made.isError).toBeFalsy();
    expect(made.content).toMatch(/agent-copy/);
    const listed = await new ToolExecutor().execute(call('worktree_list', {}), makeContext(tmpDir, 'full_access_local'));
    expect(listed.content).toMatch(/agent-copy/);
    const gone = await new ToolExecutor().execute(call('worktree_remove', { id: 'agent-copy' }), makeContext(tmpDir, 'full_access_local'));
    expect(gone.isError).toBeFalsy();
    const after = await new ToolExecutor().execute(call('worktree_list', {}), makeContext(tmpDir, 'full_access_local'));
    expect(after.content).not.toMatch(/agent-copy/);
  });

  it('refuses a path-shaped id, a helper id, and a dirty remove without force', async () => {
    const bad = await new ToolExecutor().execute(call('worktree_create', { id: '../escape' }), makeContext(tmpDir, 'full_access_local'));
    expect(bad.isError).toBe(true);
    const helper = await new ToolExecutor().execute(call('worktree_create', { id: 'helper-steal' }), makeContext(tmpDir, 'full_access_local'));
    expect(helper.isError).toBe(true);
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-dirty' }), makeContext(tmpDir, 'full_access_local'));
    const { worktreePath } = await import('../worktreeManager');
    await writeFile(path.join(worktreePath(tmpDir, 'agent-dirty'), 'scratch.txt'), 'keep me\n', 'utf8');
    const refused = await new ToolExecutor().execute(call('worktree_remove', { id: 'agent-dirty' }), makeContext(tmpDir, 'full_access_local'));
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/uncommitted|dirty|force/i);
    const forced = await new ToolExecutor().execute(call('worktree_remove', { id: 'agent-dirty', force: true }), makeContext(tmpDir, 'full_access_local'));
    expect(forced.isError).toBeFalsy();
  });

  it('refuses to remove a worktree holding ignored run output, even with force, and names the files and the folder', async () => {
    await writeFile(path.join(tmpDir, '.gitignore'), 'local-data/\n', 'utf8');
    await git(tmpDir, 'add', '-A');
    await git(tmpDir, 'commit', '-q', '-m', 'ignore local data');
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-data' }), makeContext(tmpDir, 'full_access_local'));
    const { worktreePath } = await import('../worktreeManager');
    const dest = worktreePath(tmpDir, 'agent-data');
    await mkdir(path.join(dest, 'local-data'), { recursive: true });
    await writeFile(path.join(dest, 'local-data', 'results.db'), 'keep me\n', 'utf8');
    for (const input of [{ id: 'agent-data' }, { id: 'agent-data', force: true }]) {
      const refused = await new ToolExecutor().execute(call('worktree_remove', input), makeContext(tmpDir, 'full_access_local'));
      expect(refused.isError).toBe(true);
      expect(refused.content).toContain('local-data/results.db');
      expect(refused.content).toContain(dest);
      expect(existsSync(path.join(dest, 'local-data', 'results.db'))).toBe(true);
    }
  });

  it('is blocked under suggest_only', async () => {
    const made = await new ToolExecutor().execute(call('worktree_create', { id: 'agent-blocked' }), makeContext(tmpDir, 'suggest_only'));
    expect(made.isError).toBe(true);
  });

  it('lets the run work in a worktree after enter, and returns after leave', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    const made = await new ToolExecutor().execute(call('worktree_create', { id: 'agent-enter' }), ctx);
    expect(made.isError).toBeFalsy();
    const before = await new ToolExecutor().execute(call('read_file', { path: 'tracked.txt' }), ctx);
    expect(before.content).toMatch(/one/);
    const entered = await new ToolExecutor().execute(call('worktree_enter', { id: 'agent-enter' }), ctx);
    expect(entered.isError).toBeFalsy();
    expect(ctx.root).not.toBe(tmpDir);
    await writeFile(path.join(ctx.root, 'tracked.txt'), 'in the worktree\n', 'utf8');
    const inside = await new ToolExecutor().execute(call('read_file', { path: 'tracked.txt' }), ctx);
    expect(inside.content).toMatch(/in the worktree/);
    const home = await git(tmpDir, 'show', 'HEAD:tracked.txt');
    expect(home).toBe('one');
    const left = await new ToolExecutor().execute(call('worktree_leave', {}), ctx);
    expect(left.isError).toBeFalsy();
    expect(ctx.root).toBe(tmpDir);
    const after = await new ToolExecutor().execute(call('read_file', { path: 'tracked.txt' }), ctx);
    expect(after.content).toMatch(/one/);
    expect(after.content).not.toMatch(/in the worktree/);
    expect(left.content).toMatch(/codoptic\/agent-agent-enter/);
    expect(await git(tmpDir, 'show', 'codoptic/agent-agent-enter:tracked.txt')).toBe('in the worktree');
  });

  it('refuses enter of a missing worktree, and remove of the worktree the run is in', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    const missing = await new ToolExecutor().execute(call('worktree_enter', { id: 'no-such' }), ctx);
    expect(missing.isError).toBe(true);
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-busy' }), ctx);
    await new ToolExecutor().execute(call('worktree_enter', { id: 'agent-busy' }), ctx);
    const removed = await new ToolExecutor().execute(call('worktree_remove', { id: 'agent-busy', force: true }), ctx);
    expect(removed.isError).toBe(true);
    expect(removed.content).toMatch(/leave/i);
    await new ToolExecutor().execute(call('worktree_leave', {}), ctx);
  });

  it('re-enters a saved worktree without asking again', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-resume' }), ctx);
    const { resumeEnteredWorktree } = await import('../tools/vcsTools');
    expect(resumeEnteredWorktree(ctx, 'agent-resume')).toBe(true);
    expect(ctx.root).not.toBe(tmpDir);
    expect(ctx.worktreeHome).toBe(tmpDir);
    expect(ctx.worktreeId).toBe('agent-resume');
    await writeFile(path.join(ctx.root, 'tracked.txt'), 'resumed\n', 'utf8');
    const inside = await new ToolExecutor().execute(call('read_file', { path: 'tracked.txt' }), ctx);
    expect(inside.content).toMatch(/resumed/);
  });

  it('moves the run into a worktree folder and back to the folder it left', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-move' }), ctx);
    const { worktreePath } = await import('../worktreeManager');
    const dest = worktreePath(tmpDir, 'agent-move');
    const moved = await new ToolExecutor().execute(call('session_move', { directory: dest }), ctx);
    expect(moved.isError).toBeFalsy();
    expect(ctx.root).toBe(dest);
    expect(ctx.worktreeId).toBe('agent-move');
    const home = await new ToolExecutor().execute(call('session_move', { directory: tmpDir }), ctx);
    expect(home.isError).toBeFalsy();
    expect(ctx.root).toBe(tmpDir);
    expect(ctx.worktreeId).toBeUndefined();
  });

  it('refuses session_move into a folder that is not a worktree of this project', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    const refused = await new ToolExecutor().execute(call('session_move', { directory: path.join(tmpDir, 'elsewhere') }), ctx);
    expect(refused.isError).toBe(true);
    expect(ctx.root).toBe(tmpDir);
  });

  it('moves the run by worktree id, and refuses a helper or a suggest-only run', async () => {
    const ctx = makeContext(tmpDir, 'full_access_local');
    await new ToolExecutor().execute(call('worktree_create', { id: 'agent-id' }), ctx);
    const moved = await new ToolExecutor().execute(call('session_move', { directory: 'agent-id' }), ctx);
    expect(moved.isError).toBeFalsy();
    expect(ctx.worktreeId).toBe('agent-id');
    await new ToolExecutor().execute(call('session_move', { directory: tmpDir }), ctx);
    const helper = await new ToolExecutor().execute(call('session_move', { directory: 'agent-id' }), { ...ctx, isSubagent: true });
    expect(helper.isError).toBe(true);
    expect(helper.content).toMatch(/helper/i);
    const blocked = await new ToolExecutor().execute(call('session_move', { directory: 'agent-id' }), makeContext(tmpDir, 'suggest_only'));
    expect(blocked.isError).toBe(true);
  });

  it('refuses a helper that tries to make or enter a worktree', async () => {
    const ctx = { ...makeContext(tmpDir, 'full_access_local'), isSubagent: true };
    const made = await new ToolExecutor().execute(call('worktree_create', { id: 'helper-no' }), ctx);
    expect(made.isError).toBe(true);
    expect(made.content).toMatch(/helper/i);
    const entered = await new ToolExecutor().execute(call('worktree_enter', { id: 'agent-copy' }), ctx);
    expect(entered.isError).toBe(true);
    expect(entered.content).toMatch(/helper/i);
  });
});

describe('vcsTools.createPullRequest (dispatched through ToolExecutor)', () => {
  async function withOrigin(): Promise<string> {
    const bare = await mkdtemp(path.join(os.tmpdir(), 'vcs-origin-'));
    extraDirs.push(bare);
    await git(bare, 'init', '-q', '--bare');
    await git(tmpDir, 'remote', 'add', 'origin', bare);
    return bare;
  }

  it('waits for the user to approve publishing under auto_safe_tools and never reaches the remote without it', async () => {
    const bare = await withOrigin();
    // No one is present to approve: an aborted signal ends the wait exactly as Stop does (the run is cancelled).
    await expect(
      new ToolExecutor().execute(call('create_pull_request', { title: 'PR' }), makeContext(tmpDir, 'auto_safe_tools', AbortSignal.abort())),
    ).rejects.toThrow(/abort/i);
    expect(await git(bare, 'for-each-ref')).toBe('');
  });

  it('is blocked under suggest_only and pushes nothing', async () => {
    const bare = await withOrigin();
    const result = await new ToolExecutor().execute(
      call('create_pull_request', { title: 'PR' }),
      makeContext(tmpDir, 'suggest_only'),
    );

    expect(result.isError).toBe(true);
    expect(await git(bare, 'for-each-ref')).toBe('');
  });

  it('pushes HEAD to origin without asking when the run has full access', async () => {
    const bare = await withOrigin();
    await new ToolExecutor().execute(call('create_pull_request', { title: 'PR' }), makeContext(tmpDir, 'full_access_local'));

    // `gh pr create` may fail in a sandbox with no GitHub remote; the push is what this test is about.
    expect(await git(bare, 'for-each-ref', '--format=%(refname)')).toContain('refs/heads/');
  });

  it('never pushes the default branch: it makes a branch of its own first', async () => {
    const bare = await withOrigin();
    await git(tmpDir, 'checkout', '-q', '-B', 'main');
    const result = await new ToolExecutor().execute(call('create_pull_request', { title: 'Fix login' }), makeContext(tmpDir, 'full_access_local'));

    const pushed = (await git(bare, 'for-each-ref', '--format=%(refname:short)')).split('\n').filter(Boolean);
    expect(pushed).not.toContain('main');
    expect(pushed.some((name) => name.startsWith('codoptic/fix-login'))).toBe(true);
    expect(await git(tmpDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toMatch(/^codoptic\/fix-login/);
    // The result is an error when gh cannot open the request here, which is fine; the default branch stays off the remote.
    expect(result).toBeDefined();
  });
});
