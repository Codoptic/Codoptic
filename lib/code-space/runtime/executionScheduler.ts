import { getCodeSpaceStore, type JsonCodeSpaceStore } from './serverStore';
import type { GovernedWorkPackage, ScheduledWorkRecord } from './coworkingTypes';

export interface SchedulerLimits {
  maxConcurrent: number;
  maxAttempts: number;
  maxWallClockMs: number;
}

/** Heartbeats are written at most once per this many milliseconds, for all packages together. */
export const HEARTBEAT_FLUSH_MS = 10_000;

export class ExecutionScheduler {
  private readonly pendingHeartbeats = new Map<string, { runId: string; packageId: string; at: number }>();
  private lastHeartbeatFlush = 0;
  private heartbeatTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly store: JsonCodeSpaceStore = getCodeSpaceStore(),
    private readonly limits: SchedulerLimits = { maxConcurrent: 3, maxAttempts: 3, maxWallClockMs: 30 * 60_000 },
  ) {}

  /** The wall-clock limit for one package. A package that runs longer is marked failed at the limit (audit tool-loop F19). */
  wallClockMs(): number {
    return this.limits.maxWallClockMs;
  }

  async enqueue(runId: string, packages: GovernedWorkPackage[]): Promise<ScheduledWorkRecord[]> {
    const now = Date.now();
    const records = packages.map((pkg) => ({
      id: `schedule:${runId}:${pkg.id}`,
      runId,
      packageId: pkg.id,
      status: pkg.status === 'ready' ? 'queued' : 'sleeping',
      attempts: 0,
      reason: pkg.status === 'ready' ? 'Ready for execution.' : 'Waiting for dependencies.',
      runAfter: now,
      heartbeatAt: now,
      updatedAt: now,
    }) satisfies ScheduledWorkRecord);
    await this.store.update((data) => {
      const retained = data.scheduledWork.filter((entry) => entry.runId !== runId);
      data.scheduledWork = [...retained, ...records];
    });
    return records;
  }

  async nextBatch(runId: string): Promise<ScheduledWorkRecord[]> {
    const data = await this.store.read();
    const running = data.scheduledWork.filter((item) => item.runId === runId && item.status === 'running').length;
    const available = Math.max(0, this.limits.maxConcurrent - running);
    if (available === 0) return [];
    const now = Date.now();
    return data.scheduledWork
      .filter((item) => item.runId === runId && item.status === 'queued' && (item.runAfter ?? 0) <= now && item.attempts < this.limits.maxAttempts)
      .sort((a, b) => (a.runAfter ?? 0) - (b.runAfter ?? 0))
      .slice(0, available);
  }

  async mark(runId: string, packageId: string, status: ScheduledWorkRecord['status'], reason: string): Promise<void> {
    await this.store.update((data) => {
      const record = data.scheduledWork.find((item) => item.runId === runId && item.packageId === packageId);
      if (!record) return;
      record.status = status;
      record.reason = reason;
      record.updatedAt = Date.now();
      record.heartbeatAt = Date.now();
      if (status === 'running') record.attempts += 1;
    });
  }

  /**
   * Records a package's heartbeat. The store is rewritten whole on every update, so heartbeats from all packages are
   * collected and written together at most once per HEARTBEAT_FLUSH_MS (audit durability F4). A pending batch is also
   * flushed by a timer, so the last heartbeat is not left unwritten when no more arrive.
   */
  async heartbeat(runId: string, packageId: string): Promise<void> {
    const at = Date.now();
    this.pendingHeartbeats.set(`${runId}\u0000${packageId}`, { runId, packageId, at });
    if (this.lastHeartbeatFlush === 0 || at - this.lastHeartbeatFlush >= HEARTBEAT_FLUSH_MS) {
      await this.flushHeartbeats();
      return;
    }
    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setTimeout(() => {
        this.heartbeatTimer = undefined;
        void this.flushHeartbeats();
      }, HEARTBEAT_FLUSH_MS);
      this.heartbeatTimer.unref?.();
    }
  }

  /** Writes every pending heartbeat in one store update. */
  async flushHeartbeats(): Promise<void> {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    const batch = [...this.pendingHeartbeats.values()];
    this.pendingHeartbeats.clear();
    this.lastHeartbeatFlush = Date.now();
    if (batch.length === 0) return;
    await this.store.update((data) => {
      for (const entry of batch) {
        const record = data.scheduledWork.find((item) => item.runId === entry.runId && item.packageId === entry.packageId);
        if (!record) continue;
        record.heartbeatAt = entry.at;
        record.updatedAt = entry.at;
      }
    });
  }
}
