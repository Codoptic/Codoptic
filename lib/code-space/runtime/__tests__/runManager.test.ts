import { describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '@/lib/code-space/domain';
import { RunManager } from '../runManager';

function managerWith(run: RunRecord) {
  const runs = [run];
  const store = {
    read: async () => ({ runs }),
    upsert: vi.fn(async (_collection: string, next: RunRecord) => {
      runs[0] = next;
    }),
  };
  const events = { emit: vi.fn(async () => undefined) };
  const manager = new RunManager(store as never, events as never, {} as never, {} as never, {} as never);
  return { manager, store, events };
}

const base: RunRecord = {
  id: 'run-1',
  sessionId: 's',
  projectId: 'p',
  status: 'running',
  mode: 'code',
  autonomy: 'approval_required',
  prompt: 'x',
  createdAt: 1,
  updatedAt: 1,
} as RunRecord;

describe('RunManager.cancelRun', () => {
  it('cancels a running run and emits run.cancelled', async () => {
    const { manager, events } = managerWith(base);
    expect((await manager.cancelRun('run-1')).status).toBe('cancelled');
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('leaves a %s run untouched (late Stop click)', async (status) => {
    const { manager, store, events } = managerWith({ ...base, status });
    expect((await manager.cancelRun('run-1')).status).toBe(status);
    expect(store.upsert).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('throws for an unknown run', async () => {
    const { manager } = managerWith(base);
    await expect(manager.cancelRun('nope')).rejects.toThrow(/not found/i);
  });
});
