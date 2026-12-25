import { processShared } from '@/lib/processShared';
import type { RunIndexRecord } from './runIndex';

/** A run's state changed, or it asked for one more approval. Sent by the run's own recorder (runIndex.ts). */
export interface RunSignal {
  run: RunIndexRecord;
  before: RunIndexRecord['state'] | null;
  /** Set when the change is a tool call waiting for a person. */
  toolCallId?: string;
}

type Listener = (signal: RunSignal) => void;
const listeners = processShared('runSignals.listeners', () => new Set<Listener>());

export function onRunSignal(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Never throws: an alert that cannot be sent stops no run. */
export function sendRunSignal(signal: RunSignal): void {
  for (const listener of [...listeners]) {
    try {
      listener(signal);
    } catch (error) {
      console.error('[alerts] listener failed', error instanceof Error ? error.message : error);
    }
  }
}
