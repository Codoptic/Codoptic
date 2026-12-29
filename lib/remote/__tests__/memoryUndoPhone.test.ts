import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const roots = vi.hoisted(() => ({ byRun: new Map<string, string>() }));
vi.mock('@/lib/code-space/runtime/approvalRoots', () => ({ projectRootForRun: async (runId: string) => roots.byRun.get(runId) ?? null }));

const { saveMemoryWithUndo } = await import('@/lib/code-space/runtime/memoryUndo');
const { ActSchema, act } = await import('../actions');
const requestId = 'request-memory-undo';

let mine: string;
let theirs: string;

beforeEach(async () => {
  mine = await mkdtemp(path.join(os.tmpdir(), 'memory-undo-phone-a-'));
  theirs = await mkdtemp(path.join(os.tmpdir(), 'memory-undo-phone-b-'));
  await mkdir(path.join(mine, 'memories'), { recursive: true });
  await mkdir(path.join(theirs, 'memories'), { recursive: true });
  roots.byRun.clear();
  roots.byRun.set('run:mine', mine);
  roots.byRun.set('run:theirs', theirs);
});

afterEach(async () => {
  await rm(mine, { recursive: true, force: true });
  await rm(theirs, { recursive: true, force: true });
});

describe('Undo of a memory from the phone', () => {
  it('only accepts a well-formed token', () => {
    expect(ActSchema.safeParse({ do: 'memory.undo', requestId, runId: 'run:mine', token: 'not-a-token' }).success).toBe(false);
    expect(ActSchema.safeParse({ do: 'memory.undo', requestId, runId: 'run:mine', token: 'a'.repeat(32) }).success).toBe(true);
  });

  it('takes back the save made in that run’s project', async () => {
    const { undo } = await saveMemoryWithUndo(mine, { path: 'memories/prefs.md', content: '# Prefs\nSmall patches.\n' });
    const result = await act({ do: 'memory.undo', requestId, runId: 'run:mine', token: undo!.token }, null);
    expect(result).toMatchObject({ ok: true });
    expect(await readFile(path.join(mine, 'memories/prefs.md'), 'utf8').catch(() => null)).toBeNull();
  });

  it('says so when the memory changed since, and leaves it as it is', async () => {
    const { undo } = await saveMemoryWithUndo(mine, { path: 'memories/prefs.md', content: '# Prefs\nFirst.\n' });
    await writeFile(path.join(mine, 'memories/prefs.md'), '# Prefs\nEdited.\n', 'utf8');
    const result = await act({ do: 'memory.undo', requestId, runId: 'run:mine', token: undo!.token }, null);
    expect(result).toMatchObject({ ok: false, code: 'gone', said: 'It changed since, so it stays as it is.' });
    expect(await readFile(path.join(mine, 'memories/prefs.md'), 'utf8')).toBe('# Prefs\nEdited.\n');
  });

  it('cannot undo a change made in another project, even with its token', async () => {
    const { undo } = await saveMemoryWithUndo(mine, { path: 'memories/prefs.md', content: '# Prefs\nMine.\n' });
    const result = await act({ do: 'memory.undo', requestId, runId: 'run:theirs', token: undo!.token }, null);
    expect(result).toMatchObject({ ok: false, said: 'That can no longer be undone.' });
    expect(await readFile(path.join(mine, 'memories/prefs.md'), 'utf8')).toBe('# Prefs\nMine.\n');
  });

  it('says so when the run is no longer here', async () => {
    const result = await act({ do: 'memory.undo', requestId, runId: 'run:gone', token: 'a'.repeat(32) }, null);
    expect(result).toMatchObject({ ok: false, code: 'gone' });
  });
});
