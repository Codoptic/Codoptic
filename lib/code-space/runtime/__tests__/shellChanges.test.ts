import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys3b: the model wrote services/images.js with `cat > file <<EOF` and the file never reached the ledger, so the
// reviewer, the checkpoint and the validation baseline did not see it.

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'shell-changes-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tmpDir });
  git('init', '-q');
  git('config', 'user.email', 'bench@example.invalid');
  git('config', 'user.name', 'bench');
  await writeFile(path.join(tmpDir, 'kept.js'), 'module.exports = 1;\n');
  await writeFile(path.join(tmpDir, '.gitignore'), 'ignored/\n');
  git('add', '.');
  git('commit', '-qm', 'start');
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-shell',
    projectId: 'proj-shell',
    sessionId: 'sess-shell',
    autonomy: 'full_access_local',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(['kept.js']),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    userRequest: 'Build it.',
    scratchFiles: new Set(),
  };
}

const run = (command: string): ToolCall => ({ id: 'cmd-1', name: 'run_command', input: { command } });

describe('files a shell command changes', () => {
  it('join the change record with their earlier text, and the model is told', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run("printf 'const a = 1;\\n' > made.js && printf 'module.exports = 2;\\n' > kept.js"), ctx);
    expect(result.isError).toBeFalsy();
    expect(ctx.ledger.get('made.js')).toEqual({ beforeContent: '', afterContent: 'const a = 1;\n', deleted: false, existedBefore: false });
    expect(ctx.ledger.get('kept.js')).toEqual({ beforeContent: 'module.exports = 1;\n', afterContent: 'module.exports = 2;\n', deleted: false, existedBefore: true });
    expect(result.content).toMatch(/this command changed kept\.js, made\.js; recorded as changes of this run/);
  });

  it('keep the before-state of a file the run already changed, and record a deletion', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    await executor.execute({ id: 'e1', name: 'edit_file', input: { edits: [{ path: 'kept.js', search: 'module.exports = 1;', replace: 'module.exports = 3;', reason: 'x' }] } }, ctx);
    await executor.execute(run("printf 'module.exports = 4;\\n' > kept.js"), ctx);
    expect(ctx.ledger.get('kept.js')?.beforeContent).toBe('module.exports = 1;\n');
    expect(ctx.ledger.get('kept.js')?.afterContent).toBe('module.exports = 4;\n');
    await executor.execute(run('rm kept.js'), ctx);
    expect(ctx.ledger.get('kept.js')).toMatchObject({ beforeContent: 'module.exports = 1;\n', deleted: true, existedBefore: true });
  });

  it('record nothing for a command that changes nothing, or writes only ignored files', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run('mkdir -p ignored && echo x > ignored/out.txt && cat kept.js'), ctx);
    expect(ctx.ledger.size).toBe(0);
    expect(result.content).not.toMatch(/this command changed/);
  });

  it('leave alone a file that was already changed before the command and that the command did not touch', async () => {
    await writeFile(path.join(tmpDir, 'kept.js'), 'module.exports = 9;\n');
    const ctx = makeContext();
    await new ToolExecutor().execute(run("printf 'x\\n' > other.txt"), ctx);
    expect(Array.from(ctx.ledger.keys())).toEqual(['other.txt']);
  });
});

describe('a pipe whose earlier stage fails', () => {
  it('reports every stage exit code, so `npm test | head` cannot pass as a success', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run("node -e 'console.log(\"1 failing\"); process.exit(1)' | head -5"), ctx);
    expect(result.content).toMatch(/^Exit code 0 \(the pipe's stages exited 1, 0: an earlier command failed, and the pipe hid it\)/);
    expect(result.content).toContain('1 failing');
    expect(result.content).not.toContain('__CODOPTIC');
  });

  it('says nothing more for a pipe whose stages all passed, and keeps the shell where a cd left it', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run('mkdir -p sub && cd sub && echo hi | cat'), ctx);
    expect(result.content).toMatch(/^Exit code 0 ·/);
    expect(result.content).toContain('[shell is now in sub]');
    expect(ctx.shellCwd).toBe(path.join(tmpDir, 'sub'));
  });
});

describe('a file the shell rewrote after a failed edit', () => {
  it('drops the failure and the refused draft for that file', async () => {
    const ctx = makeContext();
    ctx.editFailures.set('images.js', [{ code: 'SYNTAX_ERROR', message: "',' expected.", line: 339, at: Date.now() }]);
    ctx.syntaxDrafts = new Map([['images.js', { content: 'broken', base: '' }]]);
    await new ToolExecutor().execute(run("printf 'module.exports = {};\\n' > images.js"), ctx);
    expect(ctx.editFailures.has('images.js')).toBe(false);
    expect(ctx.syntaxDrafts.has('images.js')).toBe(false);
  });
});

describe('a pipe whose first stage stopped because head closed it', () => {
  it('is not reported as a hidden failure', async () => {
    const result = await new ToolExecutor().execute(run('yes | head -1'), makeContext());
    expect(result.content).toMatch(/^Exit code 0 ·/);
  });

  it('leave the change record when a command puts them back as they were at the start (re-bench sys8)', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    await executor.execute(run("printf 'module.exports = 2;\\n' > kept.js && printf 'x\\n' > made.js"), ctx);
    expect(Array.from(ctx.ledger.keys()).sort()).toEqual(['kept.js', 'made.js']);
    const result = await executor.execute(run('git checkout -- kept.js && rm made.js'), ctx);
    expect(ctx.ledger.size).toBe(0);
    expect(result.content).toMatch(/this command put kept\.js, made\.js back as it was when the run started; no longer a change of this run/);
  });
});

