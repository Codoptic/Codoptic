import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileCheckpoint } from '../checkpointManager';

let tmpDir: string | null = null;

afterEach(async () => {
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

describe('createFileCheckpoint', () => {
  it('snapshots only requested files inside the project root', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-checkpoint-'));
    await writeFile(path.join(tmpDir, 'app.ts'), 'console.log("before");\n', 'utf8');

    const checkpoint = await createFileCheckpoint({
      projectId: 'project-1',
      projectRoot: tmpDir,
      runId: 'run-1',
      reason: 'before patch',
      files: ['app.ts'],
    });

    expect(checkpoint.id).toMatch(/^checkpoint:/);
    expect(checkpoint.files).toHaveLength(1);
    expect(checkpoint.files[0]).toMatchObject({
      path: 'app.ts',
      content: 'console.log("before");\n',
      existed: true,
    });
    await expect(readFile(checkpoint.snapshotRef, 'utf8')).resolves.toContain('before patch');
  });
});

describe('checkpoint confinement', () => {
  it('refuses refs outside the checkpoint directory', async () => {
    const { loadFileCheckpoint } = await import('../checkpointManager');
    await expect(loadFileCheckpoint('/etc/hosts')).rejects.toThrow(/not a Code Space snapshot/);
    await expect(loadFileCheckpoint(`${process.cwd()}/package.json`)).rejects.toThrow(/not a Code Space snapshot/);
  });

  it('refuses a snapshot entry that names the project root', async () => {
    const { restoreFileCheckpoint } = await import('../checkpointManager');
    const root = process.cwd();
    await expect(
      restoreFileCheckpoint(root, {
        id: 'x', projectId: 'p', reason: 'r', snapshotRef: '', createdAt: 0,
        files: [{ path: 'src/..', content: null, existed: false }],
      }),
    ).rejects.toThrow(/escapes project root/);
  });

  it('refuses a snapshot taken from another project', async () => {
    const { restoreFileCheckpoint } = await import('../checkpointManager');
    await expect(
      restoreFileCheckpoint(process.cwd(), {
        id: 'x', projectId: 'p', reason: 'r', snapshotRef: '', createdAt: 0, projectRoot: '/Users/nobody/other',
        files: [],
      }),
    ).rejects.toThrow(/different project root/);
  });
});

describe('restore symlink safety', () => {
  it('refuses to restore through a symlink that leaves the project root', async () => {
    const { restoreFileCheckpoint } = await import('../checkpointManager');
    const { mkdir, symlink, writeFile: write } = await import('node:fs/promises');
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-restore-'));
    const outside = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-outside-'));
    try {
      await write(path.join(outside, 'victim.txt'), 'original', 'utf8');
      await mkdir(path.join(tmpDir, 'src'), { recursive: true });
      await symlink(path.join(outside, 'victim.txt'), path.join(tmpDir, 'src', 'app.ts'));
      const checkpoint = {
        id: 'checkpoint:1:x', projectId: 'p', reason: 'r', snapshotRef: '', createdAt: 1, projectRoot: tmpDir,
        files: [{ path: 'src/app.ts', content: 'pwned', existed: true }],
      };
      await expect(restoreFileCheckpoint(tmpDir, checkpoint as never)).rejects.toThrow(/outside the project root/);
      await expect(readFile(path.join(outside, 'victim.txt'), 'utf8')).resolves.toBe('original');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
