import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetMemory, saveMemoryWithUndo, undoMemoryChange, MEMORY_UNDO_MS } from '../memoryUndo';
import { PROJECT_MEMORY_DIR } from '../memoryManager';

let root: string;
let other: string;
const file = (base: string) => path.join(base, PROJECT_MEMORY_DIR, 'prefs.md');
const read = (base: string) => readFile(file(base), 'utf8').catch(() => null);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-memory-undo-'));
  other = await mkdtemp(path.join(process.cwd(), '.tmp-memory-undo-other-'));
  await mkdir(path.join(root, PROJECT_MEMORY_DIR), { recursive: true });
  await mkdir(path.join(other, PROJECT_MEMORY_DIR), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
});

describe('Code Space memory undo', () => {
  it('a new memory is removed by Undo', async () => {
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nSmall patches.\n' });
    expect(undo).toBeDefined();
    expect(await read(root)).toContain('Small patches');

    expect(await undoMemoryChange(root, undo!.token)).toEqual({ ok: true, path: 'memories/prefs.md' });
    expect(await read(root)).toBeNull();
  });

  it('an edited memory gets its exact earlier text back', async () => {
    await writeFile(file(root), '# Prefs\nOld line.\n', 'utf8');
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nNew line.\n' });

    expect(await undoMemoryChange(root, undo!.token)).toEqual({ ok: true, path: 'memories/prefs.md' });
    expect(await read(root)).toBe('# Prefs\nOld line.\n');
  });

  it('saving the same text again offers no Undo', async () => {
    await writeFile(file(root), '# Prefs\nSame.\n', 'utf8');
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nSame.\n' });
    expect(undo).toBeUndefined();
  });

  it('refuses when the memory changed again meanwhile, and keeps the newer text', async () => {
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nFirst.\n' });
    await writeFile(file(root), '# Prefs\nSomeone else edited.\n', 'utf8');

    expect(await undoMemoryChange(root, undo!.token)).toEqual({ ok: false, why: 'It changed since, so it stays as it is.' });
    expect(await read(root)).toBe('# Prefs\nSomeone else edited.\n');
  });

  it('a lapsed Undo says so plainly and changes nothing', async () => {
    const start = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(start);
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nKept.\n' });
    spy.mockReturnValue(start + MEMORY_UNDO_MS + 1);

    expect(await undoMemoryChange(root, undo!.token)).toEqual({ ok: false, why: 'Too late to undo. It stays as it is.' });
    expect(await read(root)).toBe('# Prefs\nKept.\n');
  });

  it('Undo works once only', async () => {
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nOnce.\n' });
    await undoMemoryChange(root, undo!.token);
    expect(await undoMemoryChange(root, undo!.token)).toEqual({ ok: false, why: 'That can no longer be undone.' });
  });

  it('a token from one project cannot undo a change in another', async () => {
    await writeFile(file(other), '# Prefs\nOther project.\n', 'utf8');
    const { undo } = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nThis project.\n' });

    expect(await undoMemoryChange(other, undo!.token)).toEqual({ ok: false, why: 'That can no longer be undone.' });
    expect(await read(root)).toBe('# Prefs\nThis project.\n');
    expect(await read(other)).toBe('# Prefs\nOther project.\n');
  });

  it('a newer save to the same memory replaces the older Undo', async () => {
    const first = await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nA.\n' });
    await saveMemoryWithUndo(root, { path: 'memories/prefs.md', content: '# Prefs\nB.\n' });
    expect(await undoMemoryChange(root, first.undo!.token)).toEqual({ ok: false, why: 'That can no longer be undone.' });
  });

  it('Forget removes the memory and Undo restores its exact text', async () => {
    await writeFile(file(root), '# Prefs\nKeep me.\n', 'utf8');
    const forgot = await forgetMemory(root, 'memories/prefs.md');
    expect(forgot).toEqual({ ok: true, path: 'memories/prefs.md', undo: expect.objectContaining({ label: expect.any(String) }) });
    expect(await read(root)).toBeNull();

    expect(await undoMemoryChange(root, forgot.ok ? forgot.undo!.token : '')).toEqual({ ok: true, path: 'memories/prefs.md' });
    expect(await read(root)).toBe('# Prefs\nKeep me.\n');
  });

  it('Forget says so when the memory is not there', async () => {
    expect(await forgetMemory(root, 'memories/missing.md')).toEqual({ ok: false, why: 'That memory is not there.' });
  });

  it('Undo of a Forget refuses when a memory has been written at that path since', async () => {
    await writeFile(file(root), '# Prefs\nGone soon.\n', 'utf8');
    const forgot = await forgetMemory(root, 'memories/prefs.md');
    await writeFile(file(root), '# Prefs\nWritten since.\n', 'utf8');

    expect(await undoMemoryChange(root, forgot.ok ? forgot.undo!.token : '')).toEqual({ ok: false, why: 'It changed since, so it stays as it is.' });
    expect(await read(root)).toBe('# Prefs\nWritten since.\n');
  });

  it('a path outside the memory folder is refused and nothing is removed', async () => {
    await writeFile(path.join(root, 'notes.md'), 'not a memory', 'utf8');
    expect(await forgetMemory(root, '../notes.md')).toEqual({ ok: false, why: 'That is not a memory path.' });
    expect(await readFile(path.join(root, 'notes.md'), 'utf8')).toBe('not a memory');
  });
});
