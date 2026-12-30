import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// read_file takes paths: several files in one call, each with the same limits as one read, and one missing file does not fail the rest.
describe('read_file with paths', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(process.cwd(), '.tmp-readpaths-'));
    await writeFile(path.join(dir, 'a.txt'), 'alpha one\nalpha two');
    await writeFile(path.join(dir, 'b.txt'), 'beta one');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const read = async (input: Record<string, unknown>) => {
    const ctx = {
      root: dir, runId: 'r', projectId: 'p', sessionId: 's',
      emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedLedger: new Map(), readFiles: new Set(), registry: createDefaultToolRegistry(),
    } as unknown as CodeAgentContext;
    return new ToolExecutor(ctx.registry).execute({ id: 'a', name: 'read_file', input }, ctx);
  };

  it('returns every file in the list, each with its own lines', async () => {
    const result = await read({ paths: ['a.txt', 'b.txt'] });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('a.txt (lines 1-2 of 2):\n1\talpha one\n2\talpha two');
    expect(result.content).toContain('b.txt (lines 1-1 of 1):\n1\tbeta one');
  });

  it('reports a missing file on its own, and still returns the others', async () => {
    const result = await read({ paths: ['missing.txt', 'b.txt'] });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('Cannot read missing.txt');
    expect(result.content).toContain('1\tbeta one');
  });

  it('is an error only when no file in the list can be read', async () => {
    const result = await read({ paths: ['missing.txt', 'gone.txt'] });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Cannot read missing.txt');
    expect(result.content).toContain('Cannot read gone.txt');
  });

  it('still reads one file given as path', async () => {
    const result = await read({ path: 'a.txt' });
    expect(result.content).toContain('1\talpha one');
  });
});
