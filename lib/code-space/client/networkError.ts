/**
 * The browser says "Failed to fetch" (Chrome), "Load failed" (Safari) or "NetworkError when attempting to fetch resource" (Firefox) when
 * the network is down or the server cannot be reached. None of that tells a person what to do, so it becomes one sentence. Any other
 * error keeps its own message: the server's wording is already written for people.
 */
const NETWORK_FAILURE = /^(failed to fetch|load failed|fetch failed|network request failed|networkerror|the network connection was lost|the internet connection appears to be offline)/i;

export const CONNECTION_LOST_MESSAGE = 'The connection to Codoptic was lost. It reconnects on its own, so try again in a moment.';

/** True when the browser could not send the request at all (no network, or the server could not be reached). */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError && NETWORK_FAILURE.test(error.message.trim());
}

export function describeNetworkError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.name === 'AbortError') return message;
  return isNetworkFailure(error) ? CONNECTION_LOST_MESSAGE : message;
}
