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
import { hiddenFailure } from '../tools/terminalTools';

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

describe('a command in a folder with many changed paths', () => {
  // More changed paths than the record holds at once used to record nothing at all, so a real edit to a tracked file was lost.
  it('still records a tracked edit, and says how many paths are not tracked', async () => {
    const ctx = makeContext();
    for (let i = 0; i < 450; i += 1) await writeFile(path.join(tmpDir, `gen-${i}.txt`), 'x\n');
    const result = await new ToolExecutor().execute(run("printf 'module.exports = 5;\\n' > kept.js"), ctx);
    expect(ctx.ledger.get('kept.js')?.afterContent).toBe('module.exports = 5;\n');
    expect(result.content).toMatch(/\d+ changed paths are not tracked/);
  });
});

describe('a pipe whose earlier stage fails', () => {
  it('reports every stage exit code, so `npm test | head` cannot pass as a success', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run("node -e 'console.log(\"1 failing\"); process.exit(1)' | head -5"), ctx);
    expect(result.content).toMatch(/^FAILED: stage 1 of the pipe exited 1\. The pipe itself ended with 0, which hides it \(all stages: 1, 0\)/);
    expect(result).toMatchObject({ isError: true, recoverable: true, exitCode: 1 });
    expect(result.content).toContain('1 failing');
    expect(result.content).not.toContain('__CODOPTIC');
  });

  it('knows an answer from a failure', () => {
    expect(hiddenFailure('grep -r nothing src | head', [[1, 0]])).toBeNull();
    expect(hiddenFailure('cd x && diff a b | cat', [[1, 0]])).toBeNull();
    expect(hiddenFailure('grep x missing.txt | head', [[2, 0]])).toMatchObject({ stage: 1, code: 2 });
    expect(hiddenFailure('yes | head -1', [[141, 0]])).toBeNull();
    expect(hiddenFailure('npm run build 2>&1 | tail -20', [[1, 0]])).toMatchObject({ stage: 1, code: 1 });
    expect(hiddenFailure('false | true', [[1, 0]])).toMatchObject({ stage: 1, code: 1 });
  });

  it('finds a failure in an earlier pipe of the line, and keeps every pipe\'s codes', async () => {
    const failed = await new ToolExecutor().execute(run('sh -c "exit 3" | tail -1 && echo fine | cat'), makeContext());
    expect(failed.content).toMatch(/^FAILED: stage 1 of the pipe exited 3/);
    expect(failed.isError).toBe(true);
    const passed = await new ToolExecutor().execute(run('echo one | cat && echo two | cat'), makeContext());
    expect(passed.content).toMatch(/^Exit code 0 ·/);
    expect(passed.content).toContain('one\ntwo');
    expect(passed.pipes).toEqual([[0, 0], [0, 0]]);
  });

  it('keeps the exit code of a line with several pipes', async () => {
    const result = await new ToolExecutor().execute(run('echo one | cat && sh -c "exit 4"'), makeContext());
    expect(result.exitCode).toBe(4);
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
});

// Files a command puts back as they were leave the change record; a checkpoint restore that changes one again brings it back.
describe('files restored during a run', () => {
  let root: string;
  beforeEach(async () => {
    // Inside the project, not the system temp folder, which the edit tools refuse.
    root = await mkdtemp(path.join(process.cwd(), '.tmp-shell-restore-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
    git('init', '-q');
    git('config', 'user.email', 'bench@example.invalid');
    git('config', 'user.name', 'bench');
    await writeFile(path.join(root, 'kept.js'), 'module.exports = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'start');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const context = (): CodeAgentContext => ({ ...makeContext(), root });

  it('leave the change record when a command puts them back as they were at the start (re-bench sys8)', async () => {
    const ctx = context();
    const executor = new ToolExecutor();
    await executor.execute(run("printf 'module.exports = 2;\\n' > kept.js && printf 'x\\n' > made.js"), ctx);
    expect(Array.from(ctx.ledger.keys()).sort()).toEqual(['kept.js', 'made.js']);
    const result = await executor.execute(run('git checkout -- kept.js && rm made.js'), ctx);
    expect(ctx.ledger.size).toBe(0);
    expect(result.content).toMatch(/this command put kept\.js, made\.js back as it was when the run started; no longer a change of this run/);
  });

  it('come back to the change record when a checkpoint restore changes one again (review finding)', async () => {
    const ctx = context();
    const executor = new ToolExecutor();
    const write = (content: string): ToolCall => ({ id: `w-${content}`, name: 'create_files', input: { files: [{ path: 'kept.js', content, reason: 'edit' }] } });
    expect((await executor.execute(write('module.exports = 2;\n'), ctx)).isError).toBeFalsy();
    await executor.execute(write('module.exports = 3;\n'), ctx);
    const holdingTwo = ctx.checkpoints.at(-1);
    expect(holdingTwo).toBeDefined();
    await executor.execute(run('git checkout -- kept.js'), ctx);
    expect(ctx.ledger.has('kept.js')).toBe(false);
    const restored = await executor.execute({ id: 'r', name: 'restore_checkpoint', input: { checkpointRef: holdingTwo!.id } }, ctx);
    expect(restored.isError).toBeFalsy();
    expect(ctx.ledger.get('kept.js')).toMatchObject({ beforeContent: 'module.exports = 1;\n', afterContent: 'module.exports = 2;\n', existedBefore: true });
  });
});

describe('a search or comparison that finds nothing', () => {
  // Exit 1 is the answer of grep, rg, diff, cmp and test: nothing matched, or the files differ. It is not a failed command.
  it('is reported as an answer that says nothing matched, not as an error', async () => {
    const ctx = makeContext();
    await writeFile(path.join(tmpDir, 'a.txt'), 'hello\n');
    const result = await new ToolExecutor().execute(run('grep -rn zzz-not-here a.txt'), ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('No matches: nothing matched');
    expect(result.exitCode).toBe(1);
  });

  it('says so for a diff that finds a difference', async () => {
    const ctx = makeContext();
    await writeFile(path.join(tmpDir, 'other.js'), 'module.exports = 2;\n');
    const result = await new ToolExecutor().execute(run('diff kept.js other.js'), ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('The files differ');
  });

  it('keeps a real error, such as a missing file (exit 2), as an error', async () => {
    const ctx = makeContext();
    const result = await new ToolExecutor().execute(run('grep -n x missing.txt'), ctx);
    expect(result).toMatchObject({ isError: true, exitCode: 2 });
    expect(result.content).not.toContain('No matches');
  });
});

