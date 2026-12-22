import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys3b: a 22 KB module with one unescaped '/' in a regex literal was refused by the syntax check and resent
// whole (about 45 s of output) to change one line, twice in one run. The refused text is now a draft that edit_file fixes.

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

describe('a whole-file write that does not parse', () => {
  it('is not written, and is fixed with one edit_file against the draft', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    const refused = await executor.execute(create('diagram.js', broken), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/^Not written: diagram\.js does not parse\. Your content is kept as a draft/);
    // The broken line of the draft is shown, marked, with its neighbours, so the fix can search for it exactly.
    expect(refused.content).toMatch(/>\s+161\tconst closeTags = \(svg\) => \(svg\.match\(\/<\/\[\^>\]\+>\/g\) \|\| \[\]\)\.length;/);
    expect(refused.content).toMatch(/ {2}\s+162\tmodule\.exports = \{ closeTags \};/);
    expect(refused.content).not.toMatch(/Repair protocol|Re-read the file/);
    expect(await exists('diagram.js')).toBe(false);

    const fixed = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(fixed.isError).toBeFalsy();
    const written = await readFile(path.join(tmpDir, 'diagram.js'), 'utf8');
    expect(written).toContain('svg.match(/<\\/[^>]+>/g)');
    expect(written).toContain('function helper39(value)');
    expect(ctx.syntaxDrafts?.size ?? 0).toBe(0);
  });

  it('stays unwritten while the fix still does not parse, and the next fix applies to the newer draft', async () => {
    const ctx = makeContext();
    const executor = new ToolExecutor();
    const twoErrors = broken.replace('return value + 3;', 'return value + ;');
    await executor.execute(create('diagram.js', twoErrors), ctx);
    const first = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(first.isError).toBe(true);
    expect(await exists('diagram.js')).toBe(false);
    const second = await executor.execute(edit('diagram.js', 'return value + ;', 'return value + 3;'), ctx);
    expect(second.isError).toBeFalsy();
    const written = await readFile(path.join(tmpDir, 'diagram.js'), 'utf8');
    expect(written).toContain('svg.match(/<\\/[^>]+>/g)');
    expect(written).toContain('return value + 3;');
  });

  it('replaces an existing file the run read once the draft parses, and leaves the file alone until then', async () => {
    await writeFile(path.join(tmpDir, 'diagram.js'), 'module.exports = {};\n');
    const ctx = makeContext();
    ctx.readFiles.add('diagram.js');
    const executor = new ToolExecutor();
    await executor.execute(create('diagram.js', broken), ctx);
    expect(await readFile(path.join(tmpDir, 'diagram.js'), 'utf8')).toBe('module.exports = {};\n');
    const fixed = await executor.execute(edit('diagram.js', 'svg.match(/</[^>]+>/g)', 'svg.match(/<\\/[^>]+>/g)'), ctx);
    expect(fixed.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'diagram.js'), 'utf8')).toContain('function helper0(value)');
  });

  it('keeps no draft for a small edit that does not parse: it is cheap to resend', async () => {
    await writeFile(path.join(tmpDir, 'small.js'), 'const a = 1;\nmodule.exports = { a };\n');
    const ctx = makeContext();
    ctx.readFiles.add('small.js');
    const refused = await new ToolExecutor().execute(edit('small.js', 'const a = 1;', 'const a = ;'), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).not.toMatch(/kept as a draft/);
    expect(ctx.syntaxDrafts?.size ?? 0).toBe(0);
  });
});
