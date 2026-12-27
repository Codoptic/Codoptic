import { processShared } from '@/lib/processShared';

/**
 * Conversations the phone asked to hear from when they finish. The watch is for the next run that ends, and then it is off.
 * It lives in this process, as the phone's other pending asks do: a restart of Codoptic clears it.
 */
const watching = processShared('remote.watchFinish', () => new Set<string>());

export function watchFinish(sessionId: string, on: boolean): void {
  if (on) watching.add(sessionId);
  else watching.delete(sessionId);
}

export const isWatchingFinish = (sessionId: string): boolean => watching.has(sessionId);

/** True once for a conversation that was asked about, then the watch is off. */
export function takeFinishWatch(sessionId: string): boolean {
  return watching.delete(sessionId);
}
