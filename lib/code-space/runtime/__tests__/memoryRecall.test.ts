import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatRecalledMemories, memoryPathsInThread, MemoryManager, PROJECT_MEMORY_DIR } from '../memoryManager';

// Round six W2.5: memory is looked up again when an error repeats or the work moves on, not only for the first prompt.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-recall-'));
  await mkdir(path.join(root, PROJECT_MEMORY_DIR), { recursive: true });
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'lock-notes.md'), '# Lock files\nThe api test writes a lock file; EPERM there means the sandbox blocked it. Move the lock to the temp folder.\n', 'utf8');
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'billing.md'), '# Billing\nInvoices round to cents.\n', 'utf8');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('memory is looked up again during a run', () => {
  it('finds the memory that matches a repeated error, which the first prompt did not match', async () => {
    const manager = new MemoryManager();
    const first = await manager.collectRelevant(root, 'Add backorder support to the inventory');
    expect(first.entries.map((entry) => entry.path)).not.toContain('memories/lock-notes.md');

    const found = await manager.recallNew(root, 'EPERM: operation not permitted, open the lock file in the api test', new Set());
    expect(found.map((entry) => entry.path)).toEqual(['memories/lock-notes.md']);
  });

  it('does not send a memory twice', async () => {
    const manager = new MemoryManager();
    const again = await manager.recallNew(root, 'EPERM on the lock file', new Set(['memories/lock-notes.md']));
    expect(again).toEqual([]);
  });

  it('says what it found as one note, and reads the paths back from a thread', async () => {
    const found = await new MemoryManager().recallNew(root, 'EPERM on the lock file', new Set());
    const note = formatRecalledMemories(found)!;
    expect(note.startsWith('Memory that matches what the run is doing now')).toBe(true);
    expect(note).toContain('--- MEMORY memories/lock-notes.md');
    expect(formatRecalledMemories([])).toBeNull();
    expect(memoryPathsInThread([{ content: note }]).has('memories/lock-notes.md')).toBe(true);
  });

  it('finds nothing for an empty or unrelated text', async () => {
    const manager = new MemoryManager();
    expect(await manager.recallNew(root, '', new Set())).toEqual([]);
    expect(await manager.recallNew(root, 'zebra gardens', new Set())).toEqual([]);
  });
});
