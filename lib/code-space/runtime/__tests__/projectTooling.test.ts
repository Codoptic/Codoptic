// @vitest-environment node
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { formatForProject, lintNoteForEdit, resetProjectTooling } from '../projectTooling';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { alreadyRead } from './alreadyRead';

// Parity build (Claude Code format-on-edit hooks, Cursor lints): after an edit the project's own formatter and linter
// speak. The formatter only reshapes what the model wrote (the file was already formatted), and the linter reports
// only errors the edit introduced. Both run from the project's own binaries, with a config present, in the shell
// sandbox, inside a time budget; a missing, slow or failing tool adds nothing.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-tooling-'));
  resetProjectTooling();
  delete process.env.CODE_SPACE_POST_EDIT_TOOLS;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  delete process.env.CODE_SPACE_POST_EDIT_TOOLS;
});

async function bin(name: string, script: string): Promise<void> {
  const dir = path.join(root, 'node_modules', '.bin');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, `#!/usr/bin/env node\n${script}\n`);
  await chmod(file, 0o755);
}

// A stand-in for prettier: reads stdin, turns tabs into two spaces. Exits 2 on the text "SYNTAX ERROR".
const FAKE_PRETTIER = `
let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  if (data.includes('SYNTAX ERROR')) { process.stderr.write('bad'); process.exit(2); }
  process.stdout.write(data.replace(/\\t/g, '  '));
});`;

// A stand-in for eslint --format json: one error per line containing BAD.
const FAKE_ESLINT = `
let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  const messages = data.split('\\n').flatMap((line, i) => (line.includes('BAD') ? [{ ruleId: 'no-bad', severity: 2, message: 'Do not write BAD', line: i + 1, column: 1 }] : []));
  process.stdout.write(JSON.stringify([{ filePath: 'x', messages }]));
  process.exit(messages.length ? 1 : 0);
});`;

describe('formatForProject', () => {
  beforeEach(async () => {
    await bin('prettier', FAKE_PRETTIER);
    await writeFile(path.join(root, '.prettierrc'), '{}\n');
  });

  it('reformats the edit when the file was already formatted before it', async () => {
    const result = await formatForProject(root, 'src/a.ts', 'const a = 1;\n  const b = 2;\n', 'const a = 1;\n  const b = 2;\n\tconst c = 3;\n');
    expect(result).toEqual({ content: 'const a = 1;\n  const b = 2;\n  const c = 3;\n', formatter: 'prettier' });
  });

  it('leaves the edit alone when the file was not formatted before it, so a small edit never reformats the file', async () => {
    const before = 'const a = 1;\n\tconst b = 2;\n';
    const after = 'const a = 1;\n\tconst b = 2;\n\tconst c = 3;\n';
    expect(await formatForProject(root, 'src/a.ts', before, after)).toEqual({ content: after });
  });

  it('formats a new file', async () => {
    expect(await formatForProject(root, 'src/new.ts', undefined, 'a\n\tb\n')).toEqual({ content: 'a\n  b\n', formatter: 'prettier' });
  });

  it('does nothing without a project config, a local binary, a supported extension, or when switched off', async () => {
    const after = 'a\n\tb\n';
    await rm(path.join(root, '.prettierrc'));
    expect(await formatForProject(root, 'src/a.ts', undefined, after)).toEqual({ content: after });
    await writeFile(path.join(root, '.prettierrc'), '{}\n');
    expect(await formatForProject(root, 'src/a.rb', undefined, after)).toEqual({ content: after });
    process.env.CODE_SPACE_POST_EDIT_TOOLS = 'off';
    expect(await formatForProject(root, 'src/a.ts', undefined, after)).toEqual({ content: after });
    process.env.CODE_SPACE_POST_EDIT_TOOLS = '';
    await rm(path.join(root, 'node_modules'), { recursive: true });
    expect(await formatForProject(root, 'src/a.ts', undefined, after)).toEqual({ content: after });
  });

  it('keeps the model\'s text when the formatter fails', async () => {
    const after = 'SYNTAX ERROR\n\tx\n';
    expect(await formatForProject(root, 'src/a.ts', undefined, after)).toEqual({ content: after });
  });

  it('gives up on a formatter that is too slow', async () => {
    await bin('prettier', 'setTimeout(() => {}, 30000);');
    const started = Date.now();
    expect(await formatForProject(root, 'src/a.ts', undefined, 'a\n\tb\n', { timeoutMs: 300 })).toEqual({ content: 'a\n\tb\n' });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('lintNoteForEdit', () => {
  beforeEach(async () => {
    await bin('eslint', FAKE_ESLINT);
    await writeFile(path.join(root, 'eslint.config.mjs'), 'export default [];\n');
  });

  it('reports only the errors the edit introduced', async () => {
    const note = await lintNoteForEdit(root, 'src/a.ts', 'ok\nBAD old\n', 'ok\nBAD old\nnew BAD line\n');
    expect(note).toContain('src/a.ts:3:1');
    expect(note).toContain('no-bad');
    expect(note).toContain('Do not write BAD');
    expect(note.match(/src\/a\.ts:\d+:\d+/g)).toHaveLength(1);
  });

  it('says nothing when the edit added no error, including a file that was already failing', async () => {
    expect(await lintNoteForEdit(root, 'src/a.ts', 'BAD old\n', 'BAD old\nfine\n')).toBe('');
    expect(await lintNoteForEdit(root, 'src/a.ts', 'ok\n', 'ok\nfine\n')).toBe('');
  });

  it('says nothing without a config or a binary, or for an unsupported file, or when switched off', async () => {
    const after = 'BAD\n';
    expect(await lintNoteForEdit(root, 'src/a.rb', 'ok\n', after)).toBe('');
    process.env.CODE_SPACE_POST_EDIT_TOOLS = 'off';
    expect(await lintNoteForEdit(root, 'src/a.ts', 'ok\n', after)).toBe('');
    process.env.CODE_SPACE_POST_EDIT_TOOLS = '';
    await rm(path.join(root, 'eslint.config.mjs'));
    expect(await lintNoteForEdit(root, 'src/a.ts', 'ok\n', after)).toBe('');
  });

  it('says nothing when the linter cannot read the file (a fatal exit), and when it is too slow', async () => {
    await bin('eslint', "process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write('oops'); process.exit(2); });");
    expect(await lintNoteForEdit(root, 'src/a.ts', 'ok\n', 'BAD\n')).toBe('');
    await bin('eslint', 'setTimeout(() => {}, 30000);');
    expect(await lintNoteForEdit(root, 'src/a.ts', 'ok\n', 'BAD\n', { timeoutMs: 300 })).toBe('');
  });
});

describe('through edit_file', () => {
  const ctx = (): CodeAgentContext =>
    ({
      root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
      checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    }) as unknown as CodeAgentContext;
  const edit = (c: CodeAgentContext, search: string, replace: string) =>
    new ToolExecutor().execute({ id: 'e', name: 'edit_file', input: { edits: [{ path: 'src/a.ts', search, replace, reason: 't' }] } } as ToolCall, c);

  beforeEach(async () => {
    await bin('prettier', FAKE_PRETTIER);
    await bin('eslint', FAKE_ESLINT);
    await writeFile(path.join(root, '.prettierrc'), '{}\n');
    await writeFile(path.join(root, 'eslint.config.mjs'), 'export default [];\n');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', 'a.ts'), 'const a = 1;\n');
  });

  it('writes the formatted text, tells the model so, and the next edit needs no re-read', async () => {
    const c = ctx();
    const result = await edit(c, 'const a = 1;\n', 'const a = 1;\n\tconst b = 2;\n');
    expect(result.isError, result.content).toBeFalsy();
    expect(await readFile(path.join(root, 'src', 'a.ts'), 'utf8')).toBe('const a = 1;\n  const b = 2;\n');
    expect(result.content).toMatch(/Formatted src\/a\.ts with prettier/);
    const next = await edit(c, 'const b = 2;', 'const b = 3;');
    expect(next.isError, next.content).toBeFalsy();
  });

  it('formats the files create_files writes, which go through the same path', async () => {
    const result = await new ToolExecutor().execute(
      { id: 'c', name: 'create_files', input: { files: [{ path: 'src/new.ts', content: 'a\n\tb\n', reason: 't' }, { path: 'src/other.ts', content: 'x\n\ty\n', reason: 't' }] } } as ToolCall,
      ctx(),
    );
    expect(result.isError, result.content).toBeFalsy();
    expect(await readFile(path.join(root, 'src', 'new.ts'), 'utf8')).toBe('a\n  b\n');
    expect(await readFile(path.join(root, 'src', 'other.ts'), 'utf8')).toBe('x\n  y\n');
    expect(result.content).toMatch(/Formatted src\/new\.ts with prettier/);
  });

  it('appends a lint note for an error the edit introduced', async () => {
    const result = await edit(ctx(), 'const a = 1;\n', 'const a = 1;\nconst BAD = 2;\n');
    expect(result.isError, result.content).toBeFalsy();
    expect(result.content).toMatch(/New eslint errors this edit introduced in src\/a\.ts/);
    expect(result.content).toContain('Do not write BAD');
  });
});
