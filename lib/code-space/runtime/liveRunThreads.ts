import type { ChatMessage, ProviderId } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';

/**
 * The runs that are going now, with a way to copy each one's conversation. A side question reads this copy and never writes to
 * the run: nothing here is shared with the run's loop except the read. Entries are added when a run's loop is set up and
 * removed when the run ends, so a finished run cannot be asked (the route then falls back to the saved conversation).
 */
export interface LiveRunThread {
  runId: string;
  sessionId: string;
  /** The project the run works in. */
  root: string;
  providerId: ProviderId;
  model: string;
  apiKey: string;
  endpoint?: string;
  /** A copy of the conversation as it stands now (the run keeps going; the copy does not change). */
  exportThread(): ChatMessage[];
}

const live = processShared('liveRunThreads', () => new Map<string, LiveRunThread>());

export function registerLiveRunThread(entry: LiveRunThread): void {
  live.set(entry.runId, entry);
}

export function getLiveRunThread(runId: string): LiveRunThread | undefined {
  return live.get(runId);
}

/** Removes the entry for a run that has ended. Only the run's own entry is removed, never a newer one for the same id. */
export function unregisterLiveRunThread(runId: string): void {
  live.delete(runId);
}
