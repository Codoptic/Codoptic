import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { isReadOnlyTool } from '../toolBudget';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-notebook-edit-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function ctx(autonomy: CodeAgentContext['autonomy'] = 'full_access_local'): CodeAgentContext {
  return {
    root,
    runId: 'run-nb-edit',
    projectId: 'p',
    sessionId: 's',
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
  };
}

const notebook = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    { cell_type: 'markdown', metadata: {}, source: ['# Analysis\n', 'Intro text'] },
    {
      cell_type: 'code',
      execution_count: 3,
      metadata: {},
      source: ['print(1)\n', 'x = 2'],
      outputs: [{ output_type: 'stream', name: 'stdout', text: ['1\n'] }],
    },
  ],
};

async function writeNotebook(name = 'analysis.ipynb'): Promise<void> {
  await writeFile(path.join(root, name), JSON.stringify(notebook, null, 1), 'utf8');
}

const run = (context: CodeAgentContext, name: string, input: Record<string, unknown>) =>
  new ToolExecutor().execute({ id: name, name, input } as ToolCall, context);

describe('edit_notebook', () => {
  it('is a mutating tool', () => {
    expect(isReadOnlyTool('edit_notebook')).toBe(false);
  });

  it('replaces one cell after the notebook was read, and clears a code cell\'s old output', async () => {
    await writeNotebook();
    const context = ctx();
    expect((await run(context, 'read_file', { path: 'analysis.ipynb' })).isError).toBeFalsy();
    const edited = await run(context, 'edit_notebook', { path: 'analysis.ipynb', do: 'replace', cell: 1, source: 'print(2)\n' });
    expect(edited.isError).toBeFalsy();
    const saved = JSON.parse(await readFile(path.join(root, 'analysis.ipynb'), 'utf8')) as typeof notebook;
    expect(saved.cells[1]!.source).toEqual(['print(2)\n']);
    expect(saved.cells[1]!.outputs).toEqual([]);
    expect(saved.cells[1]!.execution_count).toBeNull();
    expect(saved.cells[0]!.source).toEqual(['# Analysis\n', 'Intro text']);
  });

  it('refuses an edit of a notebook this run has not read', async () => {
    await writeNotebook();
    const edited = await run(ctx(), 'edit_notebook', { path: 'analysis.ipynb', do: 'replace', cell: 0, source: 'changed' });
    expect(edited.isError).toBe(true);
    expect(edited.content).toMatch(/read/i);
    expect(JSON.parse(await readFile(path.join(root, 'analysis.ipynb'), 'utf8')).cells[0].source).toEqual(['# Analysis\n', 'Intro text']);
  });

  it('inserts a cell after the named one, and deletes a cell', async () => {
    await writeNotebook();
    const context = ctx();
    await run(context, 'read_file', { path: 'analysis.ipynb' });
    const inserted = await run(context, 'edit_notebook', { path: 'analysis.ipynb', do: 'insert', cell: 0, source: 'y = 1\n', cellType: 'code' });
    expect(inserted.isError).toBeFalsy();
    const deleted = await run(context, 'edit_notebook', { path: 'analysis.ipynb', do: 'delete', cell: 0 });
    expect(deleted.isError).toBeFalsy();
    const saved = JSON.parse(await readFile(path.join(root, 'analysis.ipynb'), 'utf8')) as typeof notebook;
    expect(saved.cells).toHaveLength(2);
    expect(saved.cells[0]!.source).toEqual(['y = 1\n']);
    expect(saved.cells[1]!.cell_type).toBe('code');
  });

  it('replaces a cell named by cell_id', async () => {
    await writeFile(path.join(root, 'ids.ipynb'), JSON.stringify({
      ...notebook,
      cells: notebook.cells.map((cell, index) => ({ ...cell, id: `c${index}` })),
    }, null, 1), 'utf8');
    const context = ctx();
    await run(context, 'read_file', { path: 'ids.ipynb' });
    const edited = await run(context, 'edit_notebook', { path: 'ids.ipynb', do: 'replace', cell_id: 'c1', source: 'print(9)\n' });
    expect(edited.isError).toBeFalsy();
    expect(JSON.parse(await readFile(path.join(root, 'ids.ipynb'), 'utf8')).cells[1].source).toEqual(['print(9)\n']);
  });

  it('refuses a path that is not a notebook, a missing cell, and a secret path', async () => {
    await writeFile(path.join(root, 'notes.md'), '# hi\n', 'utf8');
    await writeNotebook();
    const context = ctx();
    await run(context, 'read_file', { path: 'notes.md' });
    await run(context, 'read_file', { path: 'analysis.ipynb' });
    expect((await run(context, 'edit_notebook', { path: 'notes.md', do: 'replace', cell: 0, source: 'x' })).isError).toBe(true);
    expect((await run(context, 'edit_notebook', { path: 'analysis.ipynb', do: 'delete', cell: 9 })).isError).toBe(true);
    expect((await run(context, 'edit_notebook', { path: '.env.ipynb', do: 'replace', cell: 0, source: 'x' })).content).toMatch(/secret/i);
  });
});
