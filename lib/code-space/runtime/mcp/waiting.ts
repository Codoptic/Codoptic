/** How often a call that has sent no progress says what it is waiting for (round six, point 4). */
export const WAIT_NOTE_MS = 20_000;

/**
 * "Waiting for <server> · 3 min 20 s so far". The server name is the one the person gave in their config. Nothing the server
 * sent is used here, so its words cannot reach the line.
 */
export function waitingWords(server: string, elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(seconds / 60);
  const time = minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
  return `Waiting for ${server} · ${time} so far`;
}
