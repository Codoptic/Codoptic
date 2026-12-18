import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashContent, PatchReview, type PatchPrevalidationInput } from '../patchReview';
import type { PatchStore, PendingPatchRecord } from '../patchStore';
import type { PatchApplyFile } from '../patchApply';

// resolvePatchTarget is lexical, so the root never has to exist on disk.
const ROOT = path.join(os.tmpdir(), 'patch-review-root');

function fakeStore(failWith?: string) {
  const saved: PendingPatchRecord[] = [];
  const store = {
    persistPendingPatch: async (patch: PendingPatchRecord) => {
      if (failWith) throw new Error(failWith);
      saved.push(patch);
      return patch;
    },
  };
  return { store: store as unknown as PatchStore, saved };
}

function input(overrides: Partial<PatchPrevalidationInput> = {}): PatchPrevalidationInput {
  return {
    root: ROOT,
    runId: 'run-1',
    projectId: 'proj-1',
    patchId: 'patch-1',
    explanation: 'explain the change',
    files: [],
    readFiles: new Set(),
    ...overrides,
  };
}

function file(overrides: Partial<PatchApplyFile> & { path: string }): PatchApplyFile {
  return { beforeContent: '', afterContent: '', ...overrides };
}

describe('hashContent', () => {
  it('returns the SHA-256 hex digest of the content', () => {
    expect(hashContent('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hashContent('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('is deterministic and sensitive to every character', () => {
    expect(hashContent('same')).toBe(hashContent('same'));
    expect(hashContent('same')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashContent('same')).not.toBe(hashContent('same\n'));
  });
});

describe('PatchReview.prevalidateAndPersist', () => {
  it('persists a normal read file as a proposed patch with before hashes and a diff', async () => {
    const { store, saved } = fakeStore();
    const review = new PatchReview(store);
    const record = await review.prevalidateAndPersist(
      input({
        files: [file({ path: 'notes.txt', beforeContent: 'a\n', afterContent: 'b\n' })],
        readFiles: new Set(['notes.txt']),
      }),
    );

    expect(record).toMatchObject({
      id: 'patch-1',
      runId: 'run-1',
      projectId: 'proj-1',
      status: 'proposed',
      filesChanged: ['notes.txt'],
      explanation: 'explain the change',
      risk: 'medium',
      beforeHashes: { 'notes.txt': hashContent('a\n') },
    });
    expect(record.diff).toContain('-a');
    expect(record.diff).toContain('+b');
    expect(saved).toEqual([record]);
  });

  it('passes an explicit risk level through', async () => {
    const { store } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(
      input({
        risk: 'high',
        files: [file({ path: 'notes.txt', beforeContent: 'a\n', afterContent: 'b\n' })],
        readFiles: new Set(['notes.txt']),
      }),
    );
    expect(record.risk).toBe('high');
  });

  it('accepts a new file that was never read (empty before, non-empty after)', async () => {
    const { store } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(
      input({ files: [file({ path: 'new.txt', afterContent: 'hello\n' })] }),
    );
    expect(record.filesChanged).toEqual(['new.txt']);
    expect(record.beforeHashes).toEqual({ 'new.txt': hashContent('') });
  });

  it('accepts a deletion of a file that was never read but has a baseline', async () => {
    const { store } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(
      input({ files: [file({ path: 'gone.txt', beforeContent: 'bye\n', deleted: true })] }),
    );
    expect(record.beforeHashes).toEqual({ 'gone.txt': hashContent('bye\n') });
    expect(record.diff).toContain('-bye');
  });

  it('persists an empty file list as an empty proposal', async () => {
    const { store, saved } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(input());
    expect(record.filesChanged).toEqual([]);
    expect(record.beforeHashes).toEqual({});
    expect(record.diff).toBe('');
    expect(saved).toHaveLength(1);
  });

  it('rejects a path that escapes the project root', async () => {
    const { store, saved } = fakeStore();
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({ files: [file({ path: '../escape.txt', beforeContent: 'a', afterContent: 'b' })], readFiles: new Set(['../escape.txt']) }),
      ),
    ).rejects.toThrow(/Invalid patch path/);
    expect(saved).toHaveLength(0);
  });

  it('rejects an unread existing file with no baseline', async () => {
    const { store } = fakeStore();
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({ files: [file({ path: 'blind.txt', beforeContent: '', afterContent: '' })] }),
      ),
    ).rejects.toThrow(/has no usable baseline/);
  });

  it('rejects an unread deletion with no baseline', async () => {
    const { store } = fakeStore();
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({ files: [file({ path: 'ghost.txt', deleted: true })] }),
      ),
    ).rejects.toThrow(/has no usable baseline/);
  });

  it('rejects invalid JSON with a syntax pre-validation error', async () => {
    const { store, saved } = fakeStore();
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({
          files: [file({ path: 'config.json', beforeContent: '{}', afterContent: '{"a": ' })],
          readFiles: new Set(['config.json']),
        }),
      ),
    ).rejects.toThrow(/failed syntax pre-validation in config.json/);
    expect(saved).toHaveLength(0);
  });

  it('accepts valid JSON', async () => {
    const { store } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(
      input({
        files: [file({ path: 'config.json', beforeContent: '{}', afterContent: '{"a": 1}' })],
        readFiles: new Set(['config.json']),
      }),
    );
    expect(record.filesChanged).toEqual(['config.json']);
  });

  it('rejects a new TypeScript file that does not parse', async () => {
    const { store } = fakeStore();
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({
          files: [file({ path: 'broken.ts', afterContent: 'const x = ;\n', existedBefore: false })],
        }),
      ),
    ).rejects.toThrow(/failed syntax pre-validation in broken.ts/);
  });

  it('skips syntax checks for deleted files', async () => {
    const { store } = fakeStore();
    const record = await new PatchReview(store).prevalidateAndPersist(
      input({
        files: [file({ path: 'config.json', beforeContent: '{"a": ', afterContent: '', deleted: true })],
        readFiles: new Set(['config.json']),
      }),
    );
    expect(record.filesChanged).toEqual(['config.json']);
  });

  it('propagates a persistence failure instead of swallowing it', async () => {
    const { store } = fakeStore('disk full');
    await expect(
      new PatchReview(store).prevalidateAndPersist(
        input({ files: [file({ path: 'notes.txt', beforeContent: 'a', afterContent: 'b' })], readFiles: new Set(['notes.txt']) }),
      ),
    ).rejects.toThrow('disk full');
  });

  it('rejects malformed file entries that are missing their content', async () => {
    const { store } = fakeStore();
    const malformed = { path: 'notes.txt', afterContent: 'b' } as unknown as PatchApplyFile;
    await expect(
      new PatchReview(store).prevalidateAndPersist(input({ files: [malformed], readFiles: new Set(['notes.txt']) })),
    ).rejects.toThrow();
  });
});
