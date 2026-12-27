/** A run younger than this stops at once; an older one asks first, on every page that can stop it. */
export const ASK_BEFORE_STOP_MS = 120_000;

/** True when stopping this run should ask first, because it has worked for a while. */
export const needsStopAsk = (startedAt: number, now = Date.now()): boolean => now - startedAt > ASK_BEFORE_STOP_MS;
