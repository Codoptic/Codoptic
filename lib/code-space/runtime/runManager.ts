import type { RunRecord } from '@/lib/code-space/domain';
import { getEventStore, type EventStore } from './eventStore';
import { getCodeSpaceStore, type JsonCodeSpaceStore } from './serverStore';

/** Reads and cancels run records. AgentRuntime starts runs. */
export class RunManager {
  constructor(
    private readonly store: JsonCodeSpaceStore = getCodeSpaceStore(),
    private readonly events: EventStore = getEventStore(),
  ) {}

  async getRun(runId: string): Promise<RunRecord | null> {
    const data = await this.store.read();
    return data.runs.find((run) => run.id === runId) ?? null;
  }

  async cancelRun(runId: string): Promise<RunRecord> {
    const run = await this.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    // A Stop that lands just after the run finished must not rewrite a completed or failed run as cancelled.
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') return run;
    const updated: RunRecord = { ...run, status: 'cancelled', completedAt: Date.now(), updatedAt: Date.now() };
    await this.store.upsert('runs', updated);
    await this.events.emit({ type: 'run.cancelled', projectId: run.projectId, sessionId: run.sessionId, runId: run.id, payload: { status: 'cancelled' } });
    return updated;
  }
}
