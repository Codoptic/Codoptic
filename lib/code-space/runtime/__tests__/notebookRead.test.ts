import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

let root: string;
beforeEach(async () => {
  // os.tmpdir() is refused by the path guard, so the temp project lives under process.cwd().
  root = await mkdtemp(path.join(process.cwd(), '.tmp-notebook-read-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root,
    runId: 'run-nb',
    projectId: 'p',
    sessionId: 's',
    autonomy: 'auto_safe_tools',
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
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['1\n'] },
        { output_type: 'execute_result', execution_count: 3, metadata: {}, data: { 'text/plain': ['2'] } },
        { output_type: 'display_data', metadata: {}, data: { 'image/png': 'AAAABBBB', 'text/plain': '<Figure>' } },
        { output_type: 'display_data', metadata: {}, data: { 'text/html': '<table>secret-html</table>', 'text/plain': 'table' } },
        { output_type: 'error', ename: 'ValueError', evalue: 'bad input', traceback: ['tb'] },
      ],
    },
    {
      cell_type: 'code',
      execution_count: null,
      metadata: {},
      source: 'y = 1',
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'z'.repeat(2_500) }],
    },
    { cell_type: 'raw', metadata: {}, source: 'raw text' },
  ],
};

async function writeNotebook(name: string, value: unknown): Promise<void> {
  await writeFile(path.join(root, name), typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

const readWith = (context: CodeAgentContext, input: Record<string, unknown>) =>
  new ToolExecutor().execute({ id: 'nb', name: 'read_file', input } as ToolCall, context);

describe('read_file on a Jupyter notebook (.ipynb)', () => {
  it('renders markdown and code cells as numbered blocks instead of raw JSON', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const result = await readWith(ctx(), { path: 'analysis.ipynb' });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/^Cells 0-3 of 4/);
    expect(result.content).toContain('# Cell 0 [markdown]');
    expect(result.content).toContain('# Analysis\nIntro text');
    expect(result.content).toContain('# Cell 1 [code]');
    expect(result.content).toContain('execution_count=3');
    expect(result.content).toContain('print(1)\nx = 2');
    expect(result.content).toContain('# Cell 3 [raw]');
    expect(result.content).not.toContain('"cell_type"');
  });

  it('shows stream, text/plain and error outputs, and omits image and html outputs', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const result = await readWith(ctx(), { path: 'analysis.ipynb' });
    expect(result.content).toContain('## Output');
    expect(result.content).toContain('1\n');
    expect(result.content).toContain('2');
    expect(result.content).toContain('ValueError: bad input');
    expect(result.content).toContain('[image output omitted]');
    expect(result.content).toContain('[html output omitted]');
    expect(result.content).not.toContain('AAAABBBB');
    expect(result.content).not.toContain('secret-html');
  });

  it('clips a long single output to 2,000 characters with a clipped marker', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const result = await readWith(ctx(), { path: 'analysis.ipynb' });
    expect(result.content).toContain('… (clipped)');
    expect(result.content).not.toContain('z'.repeat(2_001));
    expect(result.content).toContain('z'.repeat(2_000));
  });

  it('honours startCell and endCell (0-based, inclusive) and says which cells are shown', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const result = await readWith(ctx(), { path: 'analysis.ipynb', startCell: 1, endCell: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.content.split('\n')[0]).toContain('Cells 1-1 of 4');
    expect(result.content).toContain('# Cell 1 [code]');
    expect(result.content).not.toContain('# Cell 0');
    expect(result.content).not.toContain('# Cell 2');
  });

  it('applies startLine/endLine to cells for notebooks', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const result = await readWith(ctx(), { path: 'analysis.ipynb', startLine: 3, endLine: 3 });
    expect(result.content.split('\n')[0]).toContain('Cells 2-2 of 4');
    expect(result.content).toContain('# Cell 2 [code]');
    expect(result.content).not.toContain('# Cell 1 ');
  });

  it('reports the next cell to read when the output cap cuts the notebook short', async () => {
    const big = {
      cells: Array.from({ length: 40 }, (_, index) => ({
        cell_type: 'markdown',
        metadata: {},
        source: [`cell ${index} ${'w'.repeat(3_000)}`],
      })),
    };
    await writeNotebook('long.ipynb', big);
    const result = await readWith(ctx(), { path: 'long.ipynb' });
    expect(result.content).toMatch(/continue with startCell=\d+/);
  });

  it('returns a recoverable error for a notebook whose JSON does not parse', async () => {
    await writeNotebook('broken.ipynb', '{"cells": [');
    const result = await readWith(ctx(), { path: 'broken.ipynb' });
    expect(result.isError).toBe(true);
    expect(result.recoverable).toBe(true);
    expect(result.content).toMatch(/not valid JSON/);
    expect(result.content).toMatch(/not possible/);
  });

  it('returns a recoverable error for JSON that has no cells array', async () => {
    await writeNotebook('plain.ipynb', { hello: 'world' });
    const result = await readWith(ctx(), { path: 'plain.ipynb' });
    expect(result.isError).toBe(true);
    expect(result.recoverable).toBe(true);
    expect(result.content).toMatch(/no "cells" array/);
  });

  it('refuses a notebook above the whole-file read limit with the same message as other files', async () => {
    await writeFile(path.join(root, 'huge.ipynb'), 'a'.repeat(4 * 1024 * 1024 + 10), 'utf8');
    const result = await readWith(ctx(), { path: 'huge.ipynb' });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/^Cannot read huge\.ipynb: too large/);
  });

  it('records a notebook read as a read of that path (read-before-edit ledger)', async () => {
    await writeNotebook('analysis.ipynb', notebook);
    const context = ctx();
    await readWith(context, { path: 'analysis.ipynb' });
    expect(context.readFiles.has('analysis.ipynb')).toBe(true);
  });

  it('does not record a failed notebook read', async () => {
    await writeNotebook('broken.ipynb', '{"cells": [');
    const context = ctx();
    await readWith(context, { path: 'broken.ipynb' });
    expect(context.readFiles.has('broken.ipynb')).toBe(false);
  });
});
