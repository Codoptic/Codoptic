import { afterEach, expect, it, vi } from 'vitest';

/** Next.js gives the start-up hook its own copy of every module. Loading them twice here does the same. */
async function copy() {
  vi.resetModules();
  const [abort, steer, approvals, lock, capacity, clients] = await Promise.all([
    import('../runAbortRegistry'), import('../steerQueue'), import('../pendingToolApproval'), import('../workspaceLock'), import('../runCapacity'), import('../runClients'),
  ]);
  return { abort, steer, approvals, lock, capacity, clients };
}

afterEach(async () => {
  const { abort, approvals, lock, capacity, clients } = await copy();
  abort.clearRunAbort('boot-run');
  approvals.resetPendingApprovals();
  lock.releaseWorkspaceLock('/p', 'boot-run');
  capacity.releaseRunSlot('boot-run');
  clients.resetRunClientsForTests();
});

it('lets the routes stop, steer, approve and see a run the start-up hook started', async () => {
  const boot = await copy();
  const signal = boot.abort.registerRunAbort('boot-run').signal;
  boot.lock.acquireWorkspaceLock('/p', 'boot-run');
  boot.capacity.tryReserveRunSlot('boot-run');
  boot.clients.trackRun('boot-run', { projectName: 'p', headless: false });
  boot.approvals.parkToolCall({ toolCallId: 'call-1', runId: 'boot-run', name: 'run_command', input: {}, createdAt: Date.now() });
  const answer = boot.approvals.waitForApproval('call-1');

  const routes = await copy();
  expect(routes.approvals).not.toBe(boot.approvals);
  expect(routes.approvals.claimApprovalDecision('call-1')).toEqual({ ok: true });
  expect(routes.approvals.resolveApproval('call-1', 'approved')).toBe(true);
  await expect(answer).resolves.toBe('approved');

  routes.steer.enqueueSteer('boot-run', 'use tabs', 'steer');
  expect(boot.steer.drainSteerQueue('boot-run').map((item) => item.text)).toEqual(['use tabs']);
  expect(() => routes.lock.acquireWorkspaceLock('/p', 'other', { alone: true })).toThrow(/already working in this project/);
  expect(routes.capacity.holdsRunSlot('boot-run')).toBe(true);
  expect(routes.clients.listActiveRuns().map((run) => run.runId)).toEqual(['boot-run']);
  expect(routes.abort.abortRun('boot-run')).toBe(true);
  expect(signal.aborted).toBe(true);
});
