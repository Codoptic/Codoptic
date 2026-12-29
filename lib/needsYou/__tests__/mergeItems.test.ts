import { mkdtemp, rm } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { queueNeeds } from '../mergeItems';

// The queue's holds as Needs you lists them, read from a saved queue in a throwaway state folder.
let dir: string;
let root: string;
const item = (id: string, hold: string, extra: Record<string, unknown> = {}) => ({ id, sessionId: `s-${id}`, branch: `codoptic/${id}`, title: id, status: 'held', hold, reason: `${id} reason`, addedAt: 1, updatedAt: 5, ...extra });
const save = (items: unknown[]) => {
  const file = projectStatePath(root, 'merge-queue.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ paused: false, items }));
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'needs-queue-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  root = path.join(dir, 'project');
  mkdirSync(root);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

describe('merge queue needs', () => {
  it('puts a yes to run a check and a conflict under waiting, and a failed check under ready', () => {
    save([item('a', 'approval', { pending: 'npm run deploy' }), item('b', 'conflict'), item('c', 'checks')]);
    const needs = queueNeeds(root);
    expect(needs.map((need) => [need.id, need.group, need.kind])).toEqual([
      ['queue:a', 'waiting', 'queue_approval'],
      ['queue:b', 'waiting', 'queue_conflict'],
      ['queue:c', 'ready', 'queue_held'],
    ]);
    expect(needs[0]!.what).toContain('needs your OK to run npm run deploy');
    expect(needs[2]!.href).toBe('/code?session=s-c');
  });

  it('leaves out a copy that waits on another copy, and copies that are not held', () => {
    save([item('d', 'dependency'), item('e', 'in_use'), { ...item('f', 'checks'), status: 'merged' }]);
    expect(queueNeeds(root)).toEqual([]);
  });
});
