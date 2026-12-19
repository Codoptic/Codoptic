import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPendingValidation, removePendingValidation, savePendingValidation, type PendingValidationRecord } from '../pendingValidation';

const dirs: string[] = [];
afterEach(async () => {
  delete process.env.CODE_SPACE_PENDING_VALIDATION_PATH;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function storeFile(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pending-store-'));
  dirs.push(dir);
  const file = path.join(dir, 'pending.json');
  process.env.CODE_SPACE_PENDING_VALIDATION_PATH = file;
  return file;
}

function record(runId: string): PendingValidationRecord {
  return {
    runId,
    sessionId: 's',
    projectRoot: '/projects/app',
    projectName: 'app',
    prompt: 'p',
    instructionPaths: [],
    isGit: false,
    unifiedDiff: '',
    createdAt: 0,
    files: [],
  };
}

describe('pending validation store (audit PA-5, PA-8)', () => {
  it('keeps both records when two runs save at the same time', async () => {
    await storeFile();
    await Promise.all([savePendingValidation(record('run-a')), savePendingValidation(record('run-b'))]);
    expect((await loadPendingValidation('run-a'))?.runId).toBe('run-a');
    expect((await loadPendingValidation('run-b'))?.runId).toBe('run-b');
  });

  it('does not erase a corrupt store on the next save', async () => {
    const file = await storeFile();
    await writeFile(file, '{not json', 'utf8');
    await expect(savePendingValidation(record('run-c'))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('{not json');
  });

  it('writes the store owner-only and removes a record', async () => {
    const file = await storeFile();
    await savePendingValidation(record('run-d'));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await removePendingValidation('run-d');
    expect(await loadPendingValidation('run-d')).toBeNull();
  });
});

describe('session approval scope (audit TL-2)', () => {
  it('does not carry an approval to a different call of the same tool', async () => {
    const { sessionApprovalKey, approveForSession, isApprovedForSession } = await import('../pendingToolApproval');
    const first = sessionApprovalKey('edit_file', { edits: [{ search: 'a', replace: 'b' }] }, 'run-x');
    const second = sessionApprovalKey('edit_file', { edits: [{ search: 'c', replace: 'd' }] }, 'run-x');
    approveForSession(first);
    expect(isApprovedForSession(first)).toBe(true);
    expect(isApprovedForSession(second)).toBe(false);
  });
});
