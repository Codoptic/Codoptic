import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys3b and sys5: a 22 KB module with one unescaped '/' in a regex literal was refused by the syntax check and
// resent whole, then written with `cat >` in the shell. At full access a write that does not parse is now written and its
// errors reported; only a proposal, which could not be applied, is refused and kept as a draft for edit_file to fix.

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-draft-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-draft',
    projectId: 'proj-draft',
    sessionId: 'sess-draft',
    autonomy: 'full_access_local',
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
    userRequest: 'Build the diagram module.',
    scratchFiles: new Set(),
  };
}

const create = (filePath: string, content: string): ToolCall => ({
  id: 'create-1',
  name: 'create_files',
  input: { files: [{ path: filePath, content, reason: 'build' }] },
});
const edit = (filePath: string, search: string, replace: string): ToolCall => ({
  id: 'edit-1',
  name: 'edit_file',
  input: { edits: [{ path: filePath, search, replace, reason: 'fix' }] },
});

const body = Array.from({ length: 40 }, (_, i) => `function helper${i}(value) {\n  return value + ${i};\n}\n`).join('\n');
const broken = `${body}\nconst closeTags = (svg) => (svg.match(/</[^>]+>/g) || []).length;\nmodule.exports = { closeTags };\n`;
const exists = (relative: string) => stat(path.join(tmpDir, relative)).then(() => true, () => false);

describe('a write that does not parse, at full access', () => {
  it('is written, with its errors and their lines leading the result, and recorded until a write makes it parse', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    const written = await executor.execute(create('diagram.js', broken), ctx);
    expect(written.isError).toBeFalsy();
    expect(written.content).toMatch(/^Written, but diagram\.js does not parse\./);
    // The broken line is shown, marked, with its neighbours, so the fix can search for it exactly.
    expect(written.content).toMatch(/>\s+161\tconst closeTags = \(svg\) => \(svg\.match\(\/<\/\[\^>\]\+>\/g\) \|\| \[\]\)\.length;/);
    expect(written.content).toMatch(/ {2}\s+162\tmodule\.exports = \{ closeTags \};/);
    expect(await readFile(path.join(tmpDir, 'diagram.js'), 'utf8')).toBe(broken);
    expect(ctx.editFailures.get('diagram.js')?.[0]?.code).toBe('SYNTAX_ERROR');

    const fixed = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(fixed.content).not.toMatch(/does not parse/);
    expect(await readFile(path.join(tmpDir, 'diagram.js'), 'utf8')).toContain('svg.match(/<\\/[^>]+>/g)');
    expect(ctx.editFailures.has('diagram.js')).toBe(false);
  });

  it('still reports a file the run broke when the next edit leaves it broken, measured from the run start', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    await executor.execute(create('diagram.js', broken.replace('return value + 3;', 'return value + ;')), ctx);
    const first = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(first.content).toMatch(/^Written, but diagram\.js does not parse/);
    expect(ctx.editFailures.get('diagram.js')?.length).toBeGreaterThan(0);
    const second = await executor.execute(edit('diagram.js', 'return value + ;', 'return value + 3;'), ctx);
    expect(second.content).not.toMatch(/does not parse/);
    expect(ctx.editFailures.has('diagram.js')).toBe(false);
  });

  it('writes and reports a small edit that breaks a file that parsed', async () => {
    await writeFile(path.join(tmpDir, 'small.js'), 'const a = 1;\nmodule.exports = { a };\n');
    const ctx = makeContext();
    ctx.readFiles.add('small.js');
    const result = await new ToolExecutor().execute(edit('small.js', 'const a = 1;', 'const a = ;'), ctx);
    expect(result.content).toMatch(/^Written, but small\.js does not parse/);
    expect(await readFile(path.join(tmpDir, 'small.js'), 'utf8')).toBe('const a = ;\nmodule.exports = { a };\n');
  });
});

describe('a whole-file write that does not parse, as a proposal', () => {
  it('is not proposed, and is fixed with one edit_file against the draft', async () => {
    const ctx = { ...makeContext(), autonomy: 'suggest_only' as const };
    const executor = new ToolExecutor();
    const refused = await executor.execute(create('diagram.js', broken), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/^Not written: diagram\.js does not parse\. Your content is kept as a draft/);
    expect(refused.content).toMatch(/>\s+161\tconst closeTags/);
    expect(ctx.proposedLedger.has('diagram.js')).toBe(false);

    const fixed = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(fixed.isError, fixed.content).toBeFalsy();
    expect(ctx.proposedLedger.get('diagram.js')?.afterContent).toContain('svg.match(/<\\/[^>]+>/g)');
    expect(ctx.proposedLedger.get('diagram.js')?.afterContent).toContain('function helper39(value)');
    expect(await exists('diagram.js')).toBe(false);
    expect(ctx.syntaxDrafts?.size ?? 0).toBe(0);
  });

  it('holds back only the file that does not parse, and names what it did with the others', async () => {
    const ctx = { ...makeContext(), autonomy: 'suggest_only' as const };
    const files = [
      { path: 'src/items.js', content: 'export const a = 1;\n', reason: 'one' },
      { path: 'test/items.test.js', content: "test('a', () => {});\n\", \"reason\": \"Tests\n", reason: 'its test' },
      { path: 'src/move.js', content: 'export const b = 2;\n', reason: 'two' },
    ];
    const result = await new ToolExecutor().execute({ id: 'c', name: 'create_files', input: { files } }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/^Not written: test\/items\.test\.js does not parse/);
    expect(result.content).toContain('The other files of this call are proposed, so do not send them again: src/items.js, src/move.js.');
    expect([...ctx.proposedLedger.keys()]).toEqual(['src/items.js', 'src/move.js']);
    expect(ctx.editFailures.has('test/items.test.js')).toBe(true);
  });
});

describe('a throwaway check under .agent/scratch', () => {
  it('can be edited right after it was written, without reading it back', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    await executor.execute(create('.agent/scratch/try.mjs', "import '../src/a.js';\n"), ctx);
    const fixed = await executor.execute(edit('.agent/scratch/try.mjs', '../src/a.js', '../../src/a.js'), ctx);
    expect(fixed.isError, fixed.content).toBeFalsy();
    expect(await readFile(path.join(tmpDir, '.agent/scratch/try.mjs'), 'utf8')).toBe("import '../../src/a.js';\n");
  });

  it('is sent there when it was put straight into .agent, in every mode', async () => {
    for (const autonomy of ['suggest_only', 'full_access_local'] as const) {
      const ctx = { ...makeContext(), autonomy };
      const refused = await new ToolExecutor().execute(create('.agent/verify.test.mjs', 'export {};\n'), ctx);
      expect(refused.isError).toBe(true);
      expect(refused.content).toContain('.agent/scratch/verify.test.mjs');
      expect(ctx.proposedLedger.size + ctx.ledger.size).toBe(0);
      expect(await exists('.agent')).toBe(false);
      const notes = await new ToolExecutor().execute(create('.agent/plan-notes.md', '# Plan\n'), ctx);
      expect(notes.isError, notes.content).toBeFalsy();
    }
  });
});
