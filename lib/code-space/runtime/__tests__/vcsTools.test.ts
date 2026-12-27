import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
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
    const result = await new ToolExecutor().execute(
      call('git_commit', { message: 'add new file' }),
      makeContext(tmpDir, 'full_access_local'),
    );

    expect(result.isError).toBeFalsy();
    expect(await headSubject()).toBe('add new file');
    expect(await git(tmpDir, 'show', '--name-only', '--format=', 'HEAD')).toBe('new.txt');
    expect(await porcelain()).toBe('');
  });

  it('commits a modified tracked file', async () => {
    await writeFile(path.join(tmpDir, 'tracked.txt'), 'two\n', 'utf8');
    const result = await new ToolExecutor().execute(
      call('git_commit', { message: 'update tracked' }),
      makeContext(tmpDir, 'full_access_local'),
    );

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
