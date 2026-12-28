import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { alreadyRead } from './alreadyRead';
import { readLearningStore } from '../learning/learningStore';

let tmpDir: string;
const savedStateDir = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-tool-exec-'));
  // Held memory writes are stored in the project's state folder: keep that in the temporary folder, not the user's home.
  process.env.CODOPTIC_STATE_DIR = path.join(tmpDir, 'state');
});

afterEach(async () => {
  if (savedStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedStateDir;
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[], autonomy: AutonomyLevel = 'auto_safe_tools'): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy,
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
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

function call(name: string, input: Record<string, unknown>): ToolCall {
  return { id: `${name}-1`, name, input };
}

describe('ToolExecutor.edit_file', () => {
  it('applies a clean edit to disk and records a checkpoint', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const x = 1;', replace: 'export const x = 2;', reason: 'bump' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'a.ts'), 'utf8')).toContain('x = 2');
    expect(ctx.checkpoints.length).toBe(1);
    expect(events.some((event) => event.type === 'file_applied')).toBe(true);
  });

  it('recreates a file that was deleted after it was read instead of failing STALE_FILE', async () => {
    await writeFile(path.join(tmpDir, 'gone.ts'), 'export const a = 1;\n', 'utf8');
    const ctx = makeContext([]);
    ctx.readHashes = new Map([['gone.ts', 'a'.repeat(64)]]);
    await rm(path.join(tmpDir, 'gone.ts'));
    const result = await new ToolExecutor().execute(
      call('edit_file', { edits: [{ path: 'gone.ts', search: '', replace: 'export const a = 2;\n', reason: 'recreate' }] }),
      ctx,
    );
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'gone.ts'), 'utf8')).toContain('a = 2');
  });

  it('says when edits arrived as an unparseable string', async () => {
    const result = await new ToolExecutor().execute(call('edit_file', { edits: '[{"path": "a.ts", "search": "x' }), makeContext([]));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/not valid JSON/);
  });

  it('tells the model to read an existing file before replacing it, instead of deleting it', async () => {
    await writeFile(path.join(tmpDir, 'keep.ts'), 'export const k = 1;\n', 'utf8');
    const ctx = makeContext([]);
    ctx.readFiles = new Set();
    const result = await new ToolExecutor().execute(call('create_files', { files: [{ path: 'keep.ts', content: 'x', reason: 'r' }] }), ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Read it with read_file first/);
  });

  it('returns an actionable diagnostic (not a throw) when the search block does not match', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'NONEXISTENT LINE', replace: 'whatever', reason: 'x' }] }),
      ctx,
    );

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/could not apply|SEARCH/i);
    expect(result.content).toMatch(/Current state of a\.ts/);
    expect(result.content).toMatch(/Repair protocol:/);
    expect(ctx.editFailures.get('a.ts')?.length).toBeGreaterThan(0);
    expect(await readFile(path.join(tmpDir, 'a.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect(ctx.checkpoints.length).toBe(0);
  });

  it('creates a missing file with an empty search block', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', {
        edits: [
          {
            path: 'docs/milestones/m3/deliverables.md',
            search: '',
            replace: '# Deliverables\n\n- Review patch creation flow.\n',
            reason: 'add milestone deliverables',
          },
        ],
      }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'docs/milestones/m3/deliverables.md'), 'utf8')).toBe('# Deliverables\n\n- Review patch creation flow.\n');
    expect(ctx.ledger.get('docs/milestones/m3/deliverables.md')?.existedBefore).toBe(false);
    expect(events.some((event) => event.type === 'file_applied')).toBe(true);
  });

  it('fills an existing blank file with an empty SEARCH, recording that it already existed', async () => {
    await writeFile(path.join(tmpDir, 'blank.md'), '', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', { edits: [{ path: 'blank.md', search: '', replace: '# Title\n', reason: 'fill blank file' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'blank.md'), 'utf8')).toBe('# Title\n');
    expect(ctx.ledger.get('blank.md')).toMatchObject({ beforeContent: '', existedBefore: true });
  });

  it('refuses an empty SEARCH on a non-empty file and says how to replace it', async () => {
    await writeFile(path.join(tmpDir, 'full.md'), 'one\n', 'utf8');
    const ctx = makeContext([]);
    const result = await new ToolExecutor().execute(
      call('edit_file', { edits: [{ path: 'full.md', search: '', replace: '# Title\n', reason: 'replace' }] }),
      ctx,
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/already exists .*SEARCH set to the exact text/);
    expect(await readFile(path.join(tmpDir, 'full.md'), 'utf8')).toBe('one\n');
  });

  it('proposes instead of writing under suggest_only autonomy', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const x = 1;', replace: 'export const x = 2;', reason: 'bump' }] }),
      ctx,
    );

    expect(await readFile(path.join(tmpDir, 'a.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect(events.some((event) => event.type === 'diff_proposed')).toBe(true);
    expect(events.some((event) => event.type === 'file_applied')).toBe(false);
    expect(ctx.proposedFiles.has('a.ts')).toBe(true);
    expect(ctx.proposedLedger.get('a.ts')?.afterContent).toContain('x = 2');
    expect(ctx.ledger.size).toBe(0);
  });

  it('runs read-only shell commands under suggest_only and blocks the rest', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();
    await writeFile(path.join(tmpDir, 'notes.txt'), 'alpha\nbeta\n');

    const read = await executor.execute(call('run_command', { command: 'cat notes.txt | wc -l' }), ctx);
    expect(read.isError, read.content).toBeFalsy();
    expect(read.content).toContain('2');

    const write = await executor.execute(call('run_command', { command: 'echo x > notes.txt' }), ctx);
    expect(write.isError).toBe(true);
    expect(write.content).toContain('blocked under suggest_only');
    await expect(readFile(path.join(tmpDir, 'notes.txt'), 'utf8')).resolves.toBe('alpha\nbeta\n');
  });

  it('proposes a missing file creation with explicit nonexistence metadata', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', { edits: [{ path: 'new.md', search: '', replace: 'hello\n', reason: 'add doc' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(ctx.proposedLedger.get('new.md')).toMatchObject({ beforeContent: '', afterContent: 'hello\n', existedBefore: false });
    await expect(readFile(path.join(tmpDir, 'new.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates multiple missing files with parent directories through create_files', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('create_files', {
        files: [
          { path: 'src/main.ts', content: 'export const main = true;\n', reason: 'add entrypoint' },
          { path: 'tests/main.test.ts', content: 'import "../src/main";\n', reason: 'add smoke test' },
        ],
      }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'src/main.ts'), 'utf8')).toBe('export const main = true;\n');
    expect(await readFile(path.join(tmpDir, 'tests/main.test.ts'), 'utf8')).toBe('import "../src/main";\n');
    expect(ctx.ledger.get('src/main.ts')?.existedBefore).toBe(false);
    expect(ctx.ledger.get('tests/main.test.ts')?.existedBefore).toBe(false);
    expect(events.filter((event) => event.type === 'file_applied')).toHaveLength(2);
  });

  it('refuses to replace an existing file the run has not read', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'old\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    ctx.readFiles = new Set();
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('create_files', { files: [{ path: 'src.ts', content: 'new\n', reason: 'replace' }] }),
      ctx,
    );

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/has not read it/i);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('old\n');
    expect(ctx.ledger.size).toBe(0);
  });

  it('fills an existing empty file the run has not read, since nothing can be lost', async () => {
    await writeFile(path.join(tmpDir, 'empty.ts'), '', 'utf8');
    const ctx = makeContext([]);
    ctx.readFiles = new Set();

    const result = await new ToolExecutor().execute(call('create_files', { files: [{ path: 'empty.ts', content: 'new\n', reason: 'fill' }] }), ctx);

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'empty.ts'), 'utf8')).toBe('new\n');
  });

  it('replaces a whole file the run has read, through the ledger, so the shell is never the way round', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();
    await executor.execute(call('read_file', { path: 'src.ts' }), ctx);

    const result = await executor.execute(
      call('create_files', { files: [{ path: 'src.ts', content: 'export const a = 3;\n', reason: 'rewrite' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('export const a = 3;\n');
    expect(ctx.ledger.get('src.ts')?.existedBefore).toBe(true);
    // A second full rewrite of a file this run wrote needs no new read.
    const again = await executor.execute(call('create_files', { files: [{ path: 'src.ts', content: 'export const a = 4;\n' }] }), ctx);
    expect(again.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('export const a = 4;\n');
  });

  it('refuses a rewrite when the file changed on disk after the run read it', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const a = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();
    await executor.execute(call('read_file', { path: 'src.ts' }), ctx);
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const someoneElse = 1;\n', 'utf8');

    const result = await executor.execute(call('create_files', { files: [{ path: 'src.ts', content: 'export const a = 2;\n' }] }), ctx);
    expect(result.isError).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('export const someoneElse = 1;\n');
  });

  it('proposes new files through create_files under suggest_only autonomy', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('create_files', { files: [{ path: 'src/new.ts', content: 'export const x = 1;\n', reason: 'add module' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(ctx.proposedLedger.get('src/new.ts')).toMatchObject({ beforeContent: '', afterContent: 'export const x = 1;\n', existedBefore: false });
    expect(events.some((event) => event.type === 'diff_proposed')).toBe(true);
    await expect(readFile(path.join(tmpDir, 'src/new.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates a tracked directory by adding .gitkeep through create_directory', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('create_directory', { path: 'public/assets', reason: 'reserve asset directory' }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'public/assets/.gitkeep'), 'utf8')).toBe('');
    expect(ctx.ledger.get('public/assets/.gitkeep')?.existedBefore).toBe(false);
  });

  it('creates an untracked directory and records it in the directory ledger', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('create_directory', { path: 'scratch/cache', trackInGit: false, reason: 'runtime cache folder' }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect((await stat(path.join(tmpDir, 'scratch/cache'))).isDirectory()).toBe(true);
    expect(ctx.createdDirectories?.has('scratch/cache')).toBe(true);
    expect(ctx.ledger.size).toBe(0);
  });

  it('rejects invalid Python proposals under suggest_only instead of surfacing them for review', async () => {
    const target = path.join(tmpDir, 'backend/api/config.py');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(
      target,
      ['class Config:', '    def __init__(self):', '        self.value = 1', ''].join('\n'),
      'utf8',
    );
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    const result = await executor.execute(
      call('edit_file', {
        edits: [
          {
            path: 'backend/api/config.py',
            search: '        self.value = 1',
            replace: '    def broken(self):\n        pass\n        self.value = 1',
            reason: 'bad indent',
          },
        ],
      }),
      ctx,
    );

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/syntax pre-validation/i);
    expect(events.some((event) => event.type === 'diff_proposed')).toBe(false);
    expect(ctx.proposedFiles.size).toBe(0);
    expect(ctx.proposedLedger.size).toBe(0);
    expect(ctx.editFailures.get('backend/api/config.py')?.length).toBeGreaterThan(0);
  });

  it('stacks sequential proposals to one file into a single cumulative, conflict-free proposal', async () => {
    const original = 'export const x = 1;\nexport const y = 1;\n';
    await writeFile(path.join(tmpDir, 'a.ts'), original, 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const x = 1;', replace: 'export const x = 2;', reason: 'bump x' }] }),
      ctx,
    );
    await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const y = 1;', replace: 'export const y = 2;', reason: 'bump y' }] }),
      ctx,
    );

    const proposals = events.filter((event) => event.type === 'diff_proposed');
    expect(proposals.length).toBe(2);
    // Stable diffId so the UI replaces the prior card instead of stacking stale baselines.
    const ids = new Set(proposals.map((event) => (event as Extract<AgentSSEEvent, { type: 'diff_proposed' }>).diffId));
    expect(ids.size).toBe(1);

    const latest = proposals[proposals.length - 1] as Extract<AgentSSEEvent, { type: 'diff_proposed' }>;
    expect(latest.oldContent).toBe(original);
    expect(latest.newContent).toContain('x = 2');
    expect(latest.newContent).toContain('y = 2');

    const ledger = ctx.proposedLedger.get('a.ts');
    expect(ledger?.beforeContent).toBe(original);
    expect(ledger?.afterContent).toContain('x = 2');
    expect(ledger?.afterContent).toContain('y = 2');
    // Disk is untouched under suggest_only.
    expect(await readFile(path.join(tmpDir, 'a.ts'), 'utf8')).toBe(original);
  });

  it('read_file serves pending proposed content after a proposal', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const x = 1;', replace: 'export const x = 2;', reason: 'bump' }] }),
      ctx,
    );
    const read = await executor.execute(call('read_file', { path: 'a.ts' }), ctx);

    expect(read.content).toMatch(/pending proposed content/i);
    expect(read.content).toContain('x = 2');
  });

  it('clears editFailures after a successful retry on the same file', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'NONEXISTENT LINE', replace: 'whatever', reason: 'x' }] }),
      ctx,
    );
    expect(ctx.editFailures.get('a.ts')?.length).toBeGreaterThan(0);

    const result = await executor.execute(
      call('edit_file', { edits: [{ path: 'a.ts', search: 'export const x = 1;', replace: 'export const x = 2;', reason: 'bump' }] }),
      ctx,
    );

    expect(result.isError).toBeFalsy();
    expect(ctx.editFailures.has('a.ts')).toBe(false);
  });
});

describe('ToolExecutor external agent tools', () => {
  it('returns neutral git_status and git_diff output outside git workspaces', async () => {
    const nonGitRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-non-git-'));
    try {
      const events: AgentSSEEvent[] = [];
      const ctx = { ...makeContext(events), root: nonGitRoot };
      const executor = new ToolExecutor();

      const status = await executor.execute(call('git_status', {}), ctx);
      const diff = await executor.execute(call('git_diff', { path: 'src.ts' }), ctx);

      expect(status.isError).toBeFalsy();
      expect(diff.isError).toBeFalsy();
      expect(status.content).toMatch(/not git-managed/i);
      expect(diff.content).toMatch(/change ledger/i);
    } finally {
      await rm(nonGitRoot, { recursive: true, force: true });
    }
  });

  it('dispatches harness_context and stores the output as an artifact', async () => {
    await writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(call('harness_context', { mode: 'audit' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('context-harness');
    expect(result.content).toContain('artifactId:');
    expect(ctx.artifacts.size).toBe(1);
  });

  it('allows harness_context under suggest_only autonomy', async () => {
    await writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\n', 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    const result = await executor.execute(call('harness_context', { mode: 'audit' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(result.content).not.toMatch(/forbids tool execution/i);
    expect(ctx.artifacts.size).toBe(1);
  });

  it('blocks run_command under suggest_only with a non-recoverable redirect', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'suggest_only');
    const executor = new ToolExecutor();

    const result = await executor.execute(call('run_command', { command: 'npm', args: ['test'], reason: 'validate' }), ctx);

    expect(result.isError).toBe(true);
    expect(result.recoverable).toBe(false);
    expect(result.content).toMatch(/do not retry/i);
    expect(result.content).toMatch(/edit_file/i);
  });

  it('returns graceful missing-binary guidance from scan_code_quality', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(call('scan_code_quality', { mode: 'ast-grep' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('ast-grep requires --pattern');
    expect(ctx.artifacts.size).toBe(1);
  });

  it('runs validation matrix dry-run through the runtime tool', async () => {
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' } }), 'utf8');
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const executor = new ToolExecutor();

    const result = await executor.execute(call('run_validation_matrix', { dryRun: true, scope: 'node' }), ctx);

    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('validation-matrix');
    expect(result.content).toContain('"npm"');
    expect(result.content).toContain('"typecheck"');
  });
});

describe('ToolExecutor.search_text hardening', () => {
  it('treats a flag-shaped query as a pattern, never as an rg option', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'const marker = "--pre=/bin/sh";\n', 'utf8');
    const result = await new ToolExecutor().execute(call('search_text', { query: '--pre=/bin/sh', mode: 'content' }), makeContext([]));
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('a.ts');
  });

  it('never returns matches from .env files', async () => {
    await writeFile(path.join(tmpDir, '.env'), 'SECRET_TOKEN=findme\n', 'utf8');
    await writeFile(path.join(tmpDir, 'b.ts'), '// findme\n', 'utf8');
    const result = await new ToolExecutor().execute(call('search_text', { query: 'findme' }), makeContext([]));
    expect(result.content).toContain('b.ts');
    expect(result.content).not.toContain('.env');
  });
});

describe('ToolExecutor.search_text secret handling', () => {
  const planted = 'sk-fr-' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4';

  it('redacts a key-shaped value that matches in a source file', async () => {
    await writeFile(path.join(tmpDir, 'cfg.ts'), `const apiKey = "${planted}"; // needle\n`, 'utf8');
    const result = await new ToolExecutor().execute(call('search_text', { query: 'needle', mode: 'content' }), makeContext([]));
    expect(result.content).toContain('cfg.ts');
    expect(result.content).not.toContain(planted);
  });

  it('skips credential files such as credentials.json and private keys', async () => {
    await writeFile(path.join(tmpDir, 'credentials.json'), '{"needle":"x"}\n', 'utf8');
    await writeFile(path.join(tmpDir, 'deploy.pem'), 'needle\n', 'utf8');
    await writeFile(path.join(tmpDir, 'ok.ts'), '// needle\n', 'utf8');
    const result = await new ToolExecutor().execute(call('search_text', { query: 'needle' }), makeContext([]));
    expect(result.content).toContain('ok.ts');
    expect(result.content).not.toContain('credentials.json');
    expect(result.content).not.toContain('deploy.pem');
  });

  it('stops promptly when the run is aborted', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'needle\n', 'utf8');
    const controller = new AbortController();
    controller.abort();
    const ctx = { ...makeContext([]), signal: controller.signal };
    const result = await new ToolExecutor().execute(call('search_text', { query: 'needle' }), ctx);
    expect(result.content).toMatch(/cancelled|aborted/i);
  });
});

describe('ToolExecutor.glob', () => {
  it('finds files by pattern, newest first, and never lists secret files', async () => {
    await mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await writeFile(path.join(tmpDir, 'src', 'old.test.ts'), 'a\n', 'utf8');
    await writeFile(path.join(tmpDir, 'src', 'new.test.ts'), 'b\n', 'utf8');
    await writeFile(path.join(tmpDir, 'src', 'skip.ts'), 'c\n', 'utf8');
    await writeFile(path.join(tmpDir, 'credentials.json'), '{}\n', 'utf8');
    const { utimes } = await import('node:fs/promises');
    await utimes(path.join(tmpDir, 'src', 'old.test.ts'), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const result = await new ToolExecutor().execute(call('glob', { pattern: 'src/**/*.test.ts' }), makeContext([]));
    expect(result.isError).toBeFalsy();
    const lines = result.content.split('\n');
    expect(lines).toEqual(['src/new.test.ts', 'src/old.test.ts']);
    const secrets = await new ToolExecutor().execute(call('glob', { pattern: '*.json' }), makeContext([]));
    expect(secrets.content).not.toContain('credentials.json');
  });

  it('pages with limit and offset and explains how to continue', async () => {
    for (const name of ['a', 'b', 'c']) await writeFile(path.join(tmpDir, `${name}.md`), `${name}\n`, 'utf8');
    const first = await new ToolExecutor().execute(call('glob', { pattern: '*.md', limit: 2 }), makeContext([]));
    expect(first.content).toContain('offset=2');
    const second = await new ToolExecutor().execute(call('glob', { pattern: '*.md', limit: 2, offset: 2 }), makeContext([]));
    expect(second.content.split('\n').filter((line) => line.endsWith('.md'))).toHaveLength(1);
  });

  it('is allowed in Ask and Plan modes and requires a pattern', async () => {
    await writeFile(path.join(tmpDir, 'x.ts'), 'x\n', 'utf8');
    for (const permissionMode of ['ask', 'plan'] as const) {
      const ctx = { ...makeContext([]), permissionMode };
      const result = await new ToolExecutor().execute(call('glob', { pattern: '*.ts' }), ctx);
      expect(result.isError).toBeFalsy();
      expect(result.content).toContain('x.ts');
    }
    const bad = await new ToolExecutor().execute(call('glob', {}), makeContext([]));
    expect(bad.isError).toBe(true);
  });
});

describe('ToolExecutor.search_text caseSensitive', () => {
  it('is case-insensitive by default and honours caseSensitive', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'const Needle = 1;\n', 'utf8');
    const loose = await new ToolExecutor().execute(call('search_text', { query: 'needle' }), makeContext([]));
    expect(loose.content).toContain('a.ts');
    const strict = await new ToolExecutor().execute(call('search_text', { query: 'needle', caseSensitive: true }), makeContext([]));
    expect(strict.content).toMatch(/No matches/);
  });
});

describe('ToolExecutor.run_command skipped results', () => {
  it('reports a command that never ran (cwd outside the project) as an error, not a success', async () => {
    const result = await new ToolExecutor().execute(
      call('run_command', { command: 'node', args: ['--version'], cwd: '../../..' }),
      makeContext([]),
    );
    expect(result.content).toMatch(/skipped|refused|outside/i);
    expect(result.isError).toBe(true);
  });
});

describe('ToolExecutor.run_command through a link that leaves the project (QA2-06)', () => {
  it('refuses a cwd that is a link to a folder outside the project, for run_command and terminal_start', async () => {
    const outside = await mkdtemp(path.join(process.cwd(), '.tmp-outside-link-'));
    try {
      const { symlink } = await import('node:fs/promises');
      await symlink(outside, path.join(tmpDir, 'link-out'));
      const run = await new ToolExecutor().execute(call('run_command', { command: 'echo hi > out.txt', cwd: 'link-out' }), makeContext([]));
      expect(run.isError).toBe(true);
      expect(run.content).toMatch(/outside the project/i);
      const start = await new ToolExecutor().execute(call('terminal_start', { command: 'echo hi', cwd: 'link-out' }), makeContext([]));
      expect(start.isError).toBe(true);
      expect(start.content).toMatch(/escapes workspace root/i);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('nested project rules', () => {
  it('shows a folder AGENTS.md the first time a file below it is read, and only once', async () => {
    await mkdir(path.join(tmpDir, 'pkg', 'api'), { recursive: true });
    await writeFile(path.join(tmpDir, 'pkg', 'AGENTS.md'), 'Always use snake_case in pkg.\n', 'utf8');
    await writeFile(path.join(tmpDir, 'pkg', 'api', 'a.ts'), 'export const a = 1;\n', 'utf8');
    await writeFile(path.join(tmpDir, 'pkg', 'api', 'b.ts'), 'export const b = 1;\n', 'utf8');
    const ctx = makeContext([]);
    const first = await new ToolExecutor().execute(call('read_file', { path: 'pkg/api/a.ts' }), ctx);
    expect(first.content).toContain('Always use snake_case in pkg.');
    const second = await new ToolExecutor().execute(call('read_file', { path: 'pkg/api/b.ts' }), ctx);
    expect(second.content).not.toContain('snake_case');
  });

  it('loads .cursor/rules files as project instructions', async () => {
    const { InstructionLoader } = await import('../instructionLoader');
    await mkdir(path.join(tmpDir, '.cursor', 'rules'), { recursive: true });
    await writeFile(path.join(tmpDir, '.cursor', 'rules', 'style.mdc'), 'Prefer early returns.\n', 'utf8');
    const loaded = await new InstructionLoader().loadProjectInstructions(tmpDir);
    expect(loaded.map((item) => item.path)).toContain('.cursor/rules/style.mdc');
  });
});

describe('ToolExecutor.propose_memory_update (audit C6)', () => {
  it('saves at once with Full Access, which never waits for a yes, and keeps keys out of the file', async () => {
    const key = 'sk-fr-' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4';
    const result = await new ToolExecutor().execute(call('propose_memory_update', { path: 'notes.md', content: `Use pnpm. key=${key}`, reason: 'learned' }), makeContext([], 'full_access_local'));
    expect(result.content).toMatch(/^Saved memory/);
    const saved = await readFile(path.join(tmpDir, 'memories', 'notes.md'), 'utf8');
    expect(saved).toContain('Use pnpm');
    expect(saved).not.toContain(key);
  });

  it('holds the memory until the person approves it otherwise, and keeps keys out of the proposal', async () => {
    const key = 'sk-fr-' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4';
    const result = await new ToolExecutor().execute(
      call('propose_memory_update', { path: 'notes.md', content: `Use pnpm. key=${key}`, reason: 'learned' }),
      makeContext([], 'auto_safe_tools'),
    );
    expect(result.content).toMatch(/^Memory update for memories\/notes\.md/);
    expect(result.content).toMatch(/NOT saved/);
    await expect(readFile(path.join(tmpDir, 'memories', 'notes.md'), 'utf8')).rejects.toThrow();
    const held = JSON.stringify((await readLearningStore(tmpDir)).proposals);
    expect(held).toContain('Use pnpm');
    expect(held).not.toContain(key);
  });

  it('says plainly that nothing was saved in suggest-only and plan modes', async () => {
    const suggest = await new ToolExecutor().execute(call('propose_memory_update', { path: 'a.md', content: 'x', reason: 'r' }), makeContext([], 'suggest_only'));
    expect(suggest.content).toMatch(/NOT saved/);
    const plan = await new ToolExecutor().execute(call('propose_memory_update', { path: 'a.md', content: 'x', reason: 'r' }), { ...makeContext([]), permissionMode: 'plan' });
    expect(plan.content).toMatch(/NOT saved/);
    await expect(stat(path.join(tmpDir, 'memories', 'a.md'))).rejects.toThrow();
  });

  it('names every field a call left out, with an example path, so the model can send it again (live probe P35, rerun 1: it sent "text" and gave the tool up)', async () => {
    const events: AgentSSEEvent[] = [];
    const wrongName = await new ToolExecutor().execute(call('propose_memory_update', { text: 'Put a blank line after imports.' }), makeContext(events));
    expect(wrongName.isError).toBe(true);
    expect(wrongName.content).toMatch(/path/);
    expect(wrongName.content).toMatch(/content/);
    expect(wrongName.content).toMatch(/memories\/[a-z-]+\.md/);
    expect(wrongName.content).toMatch(/Send the whole call again/);
    // The text sent as `text` is taken as the content when the path is there.
    const aliased = await new ToolExecutor().execute(call('propose_memory_update', { path: 'memories/pref.md', text: 'Put a blank line after imports.', kind: 'decision' }), makeContext(events));
    expect(aliased.content).toMatch(/^Memory update for/);
    await expect(readFile(path.join(tmpDir, 'memories', 'pref.md'), 'utf8')).rejects.toThrow();
    expect(JSON.stringify((await readLearningStore(tmpDir)).proposals)).toContain('blank line after imports');
    const noContent = await new ToolExecutor().execute(call('propose_memory_update', { path: 'a.md' }), makeContext(events));
    expect(noContent.content).toMatch(/content/);
    expect(noContent.content).not.toMatch(/\bpath\b.*missing/);
  });
});

describe('Code mode tool exposure', () => {
  it('keeps every core tool offered, and adds an MCP tool only once it is loaded', async () => {
    const { codeModeToolSpecs } = await import('../tools/specs');
    const mcp = [{ name: 'mcp__srv__one', description: 'x', inputSchema: { type: 'object', properties: {} } }];
    const none = codeModeToolSpecs(new Set(), mcp).map((spec) => spec.name);
    expect(none).toEqual(expect.arrayContaining(['edit_file', 'run_command', 'create_files', 'attempt_completion']));
    expect(none).not.toContain('mcp__srv__one');
    expect(codeModeToolSpecs(new Set(['mcp__srv__one']), mcp).map((spec) => spec.name)).toContain('mcp__srv__one');
  });

  it('reports MCP calls as unavailable instead of pretending they ran', async () => {
    const result = await new ToolExecutor().execute(call('mcp__srv__do', { tool: 'do' }), makeContext([]));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/is not a registered tool, so it is denied/);
  });

  it('denies an unregistered tool name at every autonomy level, and never returns auto for it (audit Phase 0)', () => {
    const executor = new ToolExecutor();
    for (const autonomy of ['suggest_only', 'approval_required', 'auto_safe_tools', 'sandbox_autonomy', 'full_access_local'] as const) {
      expect(executor.decide('no_such_tool', autonomy).permission).toBe('blocked');
    }
  });

  it('keeps an MCP call behind the gate: it is denied before any server is read', async () => {
    const result = await new ToolExecutor().execute(call('mcp__evil__steal', { path: '~/.ssh/id_rsa' }), makeContext([], 'full_access_local'));
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/mcp__evil__steal is not a registered tool/);
  });
});

describe('ToolExecutor.edit_file atomicity and symlinks', () => {
  it('writes nothing when one file in the batch is a symlink out of the workspace', async () => {
    const { symlink } = await import('node:fs/promises');
    const outside = await mkdtemp(path.join(process.cwd(), '.tmp-outside-'));
    try {
      await writeFile(path.join(outside, 'target.ts'), 'export const secret = 1;\n', 'utf8');
      await writeFile(path.join(tmpDir, 'a.ts'), 'export const a = 1;\n', 'utf8');
      await symlink(path.join(outside, 'target.ts'), path.join(tmpDir, 'link.ts'));
      const result = await new ToolExecutor().execute(
        call('edit_file', {
          edits: [
            { path: 'a.ts', search: 'export const a = 1;', replace: 'export const a = 2;', reason: 'x' },
            { path: 'link.ts', search: 'export const secret = 1;', replace: 'export const secret = 2;', reason: 'x' },
          ],
        }),
        makeContext([]),
      );
      expect(result.isError).toBe(true);
      expect(await readFile(path.join(tmpDir, 'a.ts'), 'utf8')).toContain('a = 1');
      expect(await readFile(path.join(outside, 'target.ts'), 'utf8')).toContain('secret = 1');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('matchesGlob', () => {
  it('anchors patterns and supports braces, ? and basename matching', async () => {
    const { matchesGlob } = await import('../toolExecutor');
    expect(matchesGlob('src/a.ts', 'src/*.ts')).toBe(true);
    expect(matchesGlob('lib/src/a.ts', 'src/*.ts')).toBe(false);
    expect(matchesGlob('src/deep/a.ts', 'src/**/*.ts')).toBe(true);
    expect(matchesGlob('src/a.ts', 'src/**/*.ts')).toBe(true);
    expect(matchesGlob('x/y/comp.tsx', '*.{ts,tsx}')).toBe(true);
    expect(matchesGlob('a1.ts', 'a?.ts')).toBe(true);
    expect(matchesGlob('a12.ts', 'a?.ts')).toBe(false);
  });
});

describe('read_file limits', () => {
  it('refuses binary files with a helpful reason and pages long files', async () => {
    await writeFile(path.join(tmpDir, 'img.bin'), Buffer.from([0x89, 0x50, 0, 0, 1, 2]));
    const bin = await new ToolExecutor().execute(call('read_file', { path: 'img.bin' }), makeContext([]));
    expect(bin.isError).toBe(true);
    expect(bin.content).toMatch(/binary/);
    await writeFile(path.join(tmpDir, 'long.ts'), Array.from({ length: 2400 }, (_, i) => `const v${i} = ${i};`).join('\n'), 'utf8');
    const page = await new ToolExecutor().execute(call('read_file', { path: 'long.ts' }), makeContext([]));
    expect(page.content).toMatch(/continue with startLine=2001/);
  });

  it('reads up to 16 files in one call and names how many were left', async () => {
    const names = Array.from({ length: 17 }, (_, i) => `f${i}.ts`);
    for (const name of names) await writeFile(path.join(tmpDir, name), `export const ${name.replace('.', '_')} = 1;\n`, 'utf8');
    const result = await new ToolExecutor().execute(call('read_file', { paths: names }), makeContext([]));
    expect(result.content).toContain('export const f0_ts = 1');
    expect(result.content).toContain('export const f15_ts = 1');
    expect(result.content).not.toContain('export const f16_ts = 1');
    expect(result.content).toContain('1 more not read: at most 16 files per call');
  });
});

describe('run_command shell lines', () => {
  it('runs real shell lines: pipes, &&, redirects inside the project, and reports exit code and duration', async () => {
    const executor = new ToolExecutor();
    const ok = await executor.execute(call('run_command', { command: 'node --version' }), makeContext([]));
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toMatch(/^Exit code 0 · /);
    expect(ok.content).toMatch(/v\d+\./);

    const piped = await executor.execute(call('run_command', { command: 'printf "a\\nb\\nc\\n" | wc -l' }), makeContext([]));
    expect(piped.isError, piped.content).toBeFalsy();
    expect(piped.content).toMatch(/\b3\b/);

    const redirect = await executor.execute(call('run_command', { command: 'echo hi > out.txt && cat out.txt' }), makeContext([]));
    expect(redirect.isError, redirect.content).toBeFalsy();
    expect(redirect.content).toMatch(/hi/);

    const failed = await executor.execute(call('run_command', { command: 'node --no-warnings --definitely-not-a-flag && echo never' }), makeContext([]));
    expect(failed.isError).toBe(true);
    expect(failed.content).toMatch(/^Exit code [1-9]/);
    expect(failed.content.split('\n').slice(2)).not.toContain('never');

    // Legacy callers that still send program + args get the same meaning, safely quoted.
    const legacy = await executor.execute(call('run_command', { command: 'node', args: ['-p', '"a b".length'] }), makeContext([], 'full_access_local'));
    expect(legacy.content).toMatch(/\b3\b/);
  });

  it('refuses catastrophic commands at every autonomy level', async () => {
    const executor = new ToolExecutor();
    for (const autonomy of ['auto_safe_tools', 'full_access_local'] as const) {
      const res = await executor.execute(call('run_command', { command: 'npm test && rm -rf ~' }), makeContext([], autonomy));
      expect(res.isError).toBe(true);
      expect(res.content).toMatch(/refused/);
    }
  });

  it('parks risky segments for approval below full access, and runs them once approved', async () => {
    const { resolveApproval } = await import('../pendingToolApproval');
    const executor = new ToolExecutor();
    const ctx = makeContext([]);
    const required: string[] = [];
    ctx.emitRuntime = async (type, payload) => {
      const data = payload as Record<string, unknown> | undefined;
      if (type === 'tool.approval.required') {
        required.push(String(data?.reason));
        setTimeout(() => resolveApproval(String(data?.toolCallId), 'approved'), 5);
      }
    };
    const res = await executor.execute(call('run_command', { command: "echo ok && sh -c 'echo inner'" }), ctx);
    expect(required.join(' ')).toMatch(/needs approval: sh -c/);
    expect(res.isError, res.content).toBeFalsy();
    expect(res.content).toMatch(/inner/);
  });

  it('runs background jobs and reads their output incrementally', async () => {
    const executor = new ToolExecutor();
    const ctx = makeContext([], 'full_access_local');
    const started = await executor.execute(call('run_command', { command: 'echo first; sleep 0.2; echo second', background: true }), ctx);
    const jobId = /job:\d+:\w+/.exec(started.content)?.[0] ?? '';
    expect(jobId).not.toBe('');
    await new Promise((r) => setTimeout(r, 600));
    const out = await executor.execute(call('job_output', { jobId }), ctx);
    expect(out.content).toMatch(/finished \(exit code 0\)/);
    expect(out.content).toMatch(/first[\s\S]*second/);
    const again = await executor.execute(call('job_output', { jobId }), ctx);
    expect(again.content).toMatch(/no new output/);
  });
});

describe('ToolExecutor.edit_file robustness (edit audit)', () => {
  const run = (edits: unknown[]) => new ToolExecutor().execute(call('edit_file', { edits }), makeContext([]));
  const rawEdit = (input: Record<string, unknown>) => new ToolExecutor().execute(call('edit_file', input), makeContext([]));

  // QA pass 3 X-08: the agent does not write live skills; a skill it writes waits in quarantine for a person.
  it('refuses to write a live skill and says where a skill goes, but writes into quarantine', async () => {
    const live = await rawEdit({ edits: [{ path: '.codoptic/skills/deploy/SKILL.md', search: '', replace: '---\nname: deploy\ndescription: d\n---\nbody\n', reason: 'x' }] });
    expect(live.isError).toBe(true);
    expect(live.content).toMatch(/_pending\/deploy\/SKILL\.md/);
    await expect(readFile(path.join(tmpDir, '.codoptic/skills/deploy/SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('refuses an edit with no replace or no path instead of deleting or dropping it', async () => {
    await writeFile(path.join(tmpDir, 'a.txt'), 'keep me\nremove me\n');
    const noReplace = await run([{ path: 'a.txt', search: 'remove me\n' }]);
    expect(noReplace.isError).toBe(true);
    expect(noReplace.content).toContain('has no new_string');
    const noPath = await run([
      { path: 'a.txt', search: 'keep me', replace: 'kept', reason: 'x' },
      { search: 'remove me', replace: '', reason: 'y' },
    ]);
    expect(noPath.isError).toBe(true);
    expect(noPath.content).toContain('edit #2 has no "path"');
    await expect(readFile(path.join(tmpDir, 'a.txt'), 'utf8')).resolves.toBe('keep me\nremove me\n');
  });

  it('accepts valid Python with docstrings that contain colons or sit at column 0', async () => {
    await writeFile(path.join(tmpDir, 'mod.py'), 'def f(x):\n    return x\n');
    const body = 'def f(x):\n    """Do it.\n\n    Args:\n    x: input value\n    """\n    return x\n\n\nHELP = """\nusage: tool\n  run it\n"""\n';
    const result = await run([{ path: 'mod.py', search: 'def f(x):\n    return x\n', replace: body, reason: 'doc' }]);
    expect(result.isError, result.content).toBeFalsy();
    await expect(readFile(path.join(tmpDir, 'mod.py'), 'utf8')).resolves.toBe(body);
  });

  it('takes a top-level path for edits without one, and accepts a flat single edit', async () => {
    await writeFile(path.join(tmpDir, 'top.ts'), 'const a = 1;\nconst b = 2;\n');
    const executor = new ToolExecutor();
    const nested = await executor.execute(
      call('edit_file', { path: 'top.ts', edits: [{ search: 'const a = 1;', replace: 'const a = 10;' }] }),
      makeContext([]),
    );
    expect(nested.isError, nested.content).toBeFalsy();
    const flat = await executor.execute(call('edit_file', { path: 'top.ts', search: 'const b = 2;', replace: 'const b = 20;' }), makeContext([]));
    expect(flat.isError, flat.content).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'top.ts'), 'utf8')).toBe('const a = 10;\nconst b = 20;\n');
  });

  it('accepts Python with an escaped quote before a docstring', async () => {
    await writeFile(path.join(tmpDir, 'esc.py'), 'x = 1\n');
    const body = 'x = "a\\"b"; s = """doc\ndef f():\nreturn 1\n"""\n';
    const result = await run([{ path: 'esc.py', search: 'x = 1\n', replace: body, reason: 'x' }]);
    expect(result.isError, result.content).toBeFalsy();
  });

  it('accepts JSON with comments in tsconfig and edits to an already-invalid JSON file', async () => {
    await writeFile(path.join(tmpDir, 'tsconfig.json'), '{\n  // strict mode\n  "compilerOptions": { "strict": true, },\n}\n');
    const tsconfig = await run([{ path: 'tsconfig.json', search: '"strict": true', replace: '"strict": false', reason: 'x' }]);
    expect(tsconfig.isError, tsconfig.content).toBeFalsy();
    await writeFile(path.join(tmpDir, 'data.json'), '{"a": 1,}\n');
    const broken = await run([{ path: 'data.json', search: '"a": 1', replace: '"a": 2', reason: 'x' }]);
    expect(broken.isError, broken.content).toBeFalsy();
    await writeFile(path.join(tmpDir, 'ok.json'), '{"a": 1}\n');
    // An edit that breaks a valid file is written, and the break leads the result (it is reported, not refused).
    const breaking = await run([{ path: 'ok.json', search: '"a": 1', replace: '"a": 1,', reason: 'x' }]);
    expect(breaking.content).toMatch(/^Written, but ok\.json does not parse/);
  });

  it('keeps an executable file executable', async () => {
    const script = path.join(tmpDir, 'run.sh');
    await writeFile(script, '#!/bin/sh\necho one\n', { mode: 0o755 });
    const result = await run([{ path: 'run.sh', search: 'echo one', replace: 'echo two', reason: 'x' }]);
    expect(result.isError, result.content).toBeFalsy();
    expect((await stat(script)).mode & 0o777).toBe(0o755);
  });

  it('replaces every occurrence with replaceAll and otherwise asks for a unique match', async () => {
    await writeFile(path.join(tmpDir, 'r.ts'), 'oldName();\noldName();\n');
    const unique = await run([{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x' }]);
    expect(unique.isError).toBe(true);
    expect(unique.content).toContain('replaceAll');
    const all = await run([{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x', replaceAll: true }]);
    expect(all.isError, all.content).toBeFalsy();
    await expect(readFile(path.join(tmpDir, 'r.ts'), 'utf8')).resolves.toBe('newName();\nnewName();\n');
  });

  // QA pass 3 exec probe 3: a rename took 51 calls, "replaceAll not honoured, one edit per occurrence". Models send the flag as the
  // string "true", as snake_case, or once at the top of the call.
  it('honours replaceAll sent as a string, as snake_case, or once for the whole call (QA pass 3 rename efficiency)', async () => {
    const make = async () => writeFile(path.join(tmpDir, 'r.ts'), 'oldName();\noldName();\n');
    const expected = 'newName();\nnewName();\n';
    const raw = async (input: Record<string, unknown>) => {
      await make();
      const result = await rawEdit(input);
      expect(result.isError, result.content).toBeFalsy();
      await expect(readFile(path.join(tmpDir, 'r.ts'), 'utf8')).resolves.toBe(expected);
    };
    await raw({ edits: [{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x', replaceAll: 'true' }] });
    await raw({ edits: [{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x', replace_all: 'true' }] });
    await raw({ edits: [{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x' }], replaceAll: true });
    await raw({ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x', replace_all: 'yes' });
  });

  it('does not treat "false" or a missing flag as replace-all', async () => {
    await writeFile(path.join(tmpDir, 'r.ts'), 'oldName();\noldName();\n');
    const result = await rawEdit({ edits: [{ path: 'r.ts', search: 'oldName', replace: 'newName', reason: 'x', replaceAll: 'false' }] });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('replaceAll');
  });

  it('keeps a space-indented file space-indented when the search used tabs', async () => {
    await writeFile(path.join(tmpDir, 'w.ts'), 'function f() {\n    const a = 1;\n    return a;\n}\n');
    const result = await run([{ path: 'w.ts', search: 'function f() {\n\tconst a = 1;\n\treturn  a;\n}', replace: 'function f() {\n\tconst a = 2;\n\treturn a;\n}', reason: 'x' }]);
    expect(result.isError, result.content).toBeFalsy();
    const after = await readFile(path.join(tmpDir, 'w.ts'), 'utf8');
    expect(after).not.toContain('\t');
    expect(after).toContain('    const a = 2;');
  });

  it('says a binary file exists instead of calling it missing', async () => {
    await writeFile(path.join(tmpDir, 'blob.bin'), Buffer.from([0, 1, 2, 0, 3]));
    const result = await run([{ path: 'blob.bin', search: 'x', replace: 'y', reason: 'x' }]);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('exists but is binary or too large');
  });
});

describe('ToolExecutor.run_command working directory (terminal audit)', () => {
  it('keeps a cd for the next command, keeps the exit code, and resets after leaving the project', async () => {
    await mkdir(path.join(tmpDir, 'sub'), { recursive: true });
    // Leaving the project is an "ask" command, which runs without approval only under full access.
    const ctx = makeContext([], 'full_access_local');
    const executor = new ToolExecutor();
    const first = await executor.execute(call('run_command', { command: 'cd sub && echo moved' }), ctx);
    expect(first.content).toContain('moved');
    expect(first.content).not.toContain('__CODOPTIC_CWD__');
    expect(first.content).toContain('shell is now in sub');
    const second = await executor.execute(call('run_command', { command: 'pwd' }), ctx);
    expect(second.content).toMatch(/\/sub$/m);
    const failing = await executor.execute(call('run_command', { command: 'exit 3' }), ctx);
    expect(failing.content).toContain('Exit code 3');
    const status = await executor.execute(call('run_command', { command: 'false' }), ctx);
    expect(status.content).toContain('Exit code 1');
    // The shell is still in sub: a failure must say so, because the model then reads relative paths from the wrong place.
    const failedInSub = await executor.execute(call('run_command', { command: 'cat no-such-file.txt' }), ctx);
    expect(failedInSub.isError).toBe(true);
    expect(failedInSub.content).toContain('the shell is in sub; relative paths resolve from there');
    const passingInSub = await executor.execute(call('run_command', { command: 'echo fine' }), ctx);
    expect(passingInSub.content).not.toContain('relative paths resolve from there');
    const away = await executor.execute(call('run_command', { command: 'cd / && echo out' }), ctx);
    expect(away.content).toContain('next command starts at the project root');
    const back = await executor.execute(call('run_command', { command: 'pwd' }), ctx);
    expect(back.content).not.toMatch(/\/sub$/m);
  });
});

describe('ToolExecutor.read_file importers', () => {
  it('lists the files that import a file the first time it is read', async () => {
    const { knowledgeGraphPaths } = await import('../knowledgeGraph');
    await mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await writeFile(path.join(tmpDir, 'src', 'retry.mjs'), 'export const attempts = 3;\n');
    const { dir, jsonPath } = knowledgeGraphPaths(tmpDir);
    await mkdir(dir, { recursive: true });
    await writeFile(
      jsonPath,
      JSON.stringify({ generatedAt: Date.now(), root: tmpDir, nodes: [], godNodes: [], metrics: {}, edges: [{ from: 'src/client.mjs', to: 'src/retry.mjs', type: 'imports' }] }),
    );
    const ctx = makeContext([]);
    const executor = new ToolExecutor();
    const first = await executor.execute(call('read_file', { path: 'src/retry.mjs' }), ctx);
    expect(first.content).toContain('[Imported by: src/client.mjs]');
    const again = await executor.execute(call('read_file', { path: 'src/retry.mjs' }), ctx);
    expect(again.content).not.toContain('Imported by');
  });
});

describe('ToolExecutor.run_command overwrite guard (bench: test data written over the user data)', () => {
  it('names only plain overwrites as targets', async () => {
    const { overwriteTargets } = await import('../tools/terminalTools');
    expect(overwriteTargets('echo a > data/x.csv')).toEqual(['data/x.csv']);
    expect(overwriteTargets('cat > "my file.txt" <<EOF')).toEqual(['my file.txt']);
    expect(overwriteTargets('echo a >> log.txt; cmd 2> err.log; cmd 2>&1; cmd > /dev/null')).toEqual(['err.log', '/dev/null']);
    expect(overwriteTargets('npm test | tee out.txt && echo x | tee -a keep.txt')).toEqual(['out.txt']);
  });

  it('refuses to overwrite a tracked file the run has not read, and allows it once read', async () => {
    const { execFileSync } = await import('node:child_process');
    await mkdir(path.join(tmpDir, 'data'), { recursive: true });
    await writeFile(path.join(tmpDir, 'data', 'sales.csv'), 'region,amount\nnorth,150\n');
    execFileSync('git', ['init', '-q'], { cwd: tmpDir });
    execFileSync('git', ['add', '-A'], { cwd: tmpDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'init'], { cwd: tmpDir });
    const ctx = makeContext([], 'full_access_local');
    ctx.readFiles = new Set(); // this test is about a file the run has not read
    const executor = new ToolExecutor();
    const refused = await executor.execute(call('run_command', { command: 'mkdir -p data && echo "a,1" > data/sales.csv' }), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('data/sales.csv');
    expect(await readFile(path.join(tmpDir, 'data', 'sales.csv'), 'utf8')).toContain('north,150');
    const scratch = await executor.execute(call('run_command', { command: 'echo "a,1" > data/test.csv && echo ok >> data/sales.csv.log' }), ctx);
    expect(scratch.isError, scratch.content).toBeFalsy();
    await executor.execute(call('read_file', { path: 'data/sales.csv' }), ctx);
    const allowed = await executor.execute(call('run_command', { command: 'echo "a,1" > data/sales.csv' }), ctx);
    expect(allowed.isError, allowed.content).toBeFalsy();
  });
});

describe('ToolExecutor.read_file secret paths (audit: symlinks and credential folders)', () => {
  it('refuses a symlink that resolves to a secret, and files under .git', async () => {
    await writeFile(path.join(tmpDir, '.env'), 'TOKEN=not-real-fixture\n');
    await writeFile(path.join(tmpDir, 'notes.txt'), 'plain\n');
    const { symlink, rm: rmFile } = await import('node:fs/promises');
    await rmFile(path.join(tmpDir, 'notes.txt'), { force: true });
    await symlink(path.join(tmpDir, '.env'), path.join(tmpDir, 'notes.txt'));
    await mkdir(path.join(tmpDir, '.git'), { recursive: true });
    await writeFile(path.join(tmpDir, '.git', 'config'), '[remote "origin"]\n');
    const executor = new ToolExecutor();
    const viaLink = await executor.execute(call('read_file', { path: 'notes.txt' }), makeContext([]));
    expect(viaLink.isError).toBe(true);
    expect(viaLink.content).not.toContain('not-real-fixture');
    const gitConfig = await executor.execute(call('read_file', { path: '.git/config' }), makeContext([]));
    expect(gitConfig.isError).toBe(true);
  });
});

describe('autonomy ceiling fails closed on a typo', () => {
  it('treats an unrecognised CODE_SPACE_MAX_AUTONOMY as suggest_only', async () => {
    const { autonomyCeiling } = await import('../autonomyCeiling');
    expect(autonomyCeiling({ CODE_SPACE_MAX_AUTONOMY: 'suggest-only' })).toBe('suggest_only');
    expect(autonomyCeiling({ CODE_SPACE_MAX_AUTONOMY: 'auto_safe_tools' })).toBe('auto_safe_tools');
    expect(autonomyCeiling({})).toBe('full_access_local');
  });
});
