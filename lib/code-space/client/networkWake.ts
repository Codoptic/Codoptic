import { createAbortError } from './sseStream';

/**
 * Signals that the device is back: the network returned, or the tab became visible again after a sleep. A backoff
 * timer is paused while a laptop sleeps, so waiting out its remaining delay on wake would leave the run looking
 * disconnected for no reason. These end the wait at once.
 */
export interface WakeEnv {
  win: EventTarget;
  doc: EventTarget & { visibilityState?: string };
  nav: { onLine?: boolean };
}

/** A page served by this machine reaches its server with no network at all (a plane, a local model). */
function servedByThisMachine(): boolean {
  const host = typeof location === 'undefined' ? '' : location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
}

function browserEnv(): WakeEnv | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  return { win: window, doc: document, nav: servedByThisMachine() ? { onLine: true } : navigator };
}

/** Resolves when the network returns or the tab becomes visible. Rejects as an abort when the signal aborts. */
export function waitForWake(signal: AbortSignal, env: WakeEnv | null = browserEnv()): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }
    const cleanup = () => {
      env?.win.removeEventListener('online', onWake);
      env?.doc.removeEventListener('visibilitychange', onVisibility);
      signal.removeEventListener('abort', onAbort);
    };
    const onWake = () => {
      cleanup();
      resolve();
    };
    const onVisibility = () => {
      if (env?.doc.visibilityState === 'visible') onWake();
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    env?.win.addEventListener('online', onWake);
    env?.doc.addEventListener('visibilitychange', onVisibility);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * True only when the browser reports no network and Codoptic is on another machine (a phone). Unknown counts as online, so a
 * missing signal never blocks a retry.
 */
export function isOffline(env: WakeEnv | null = browserEnv()): boolean {
  return env?.nav.onLine === false;
}

/** Resolves when the browser reports a network. Returns at once when it already does. */
export function waitForOnline(signal: AbortSignal, env: WakeEnv | null = browserEnv()): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }
    if (!isOffline(env)) {
      resolve();
      return;
    }
    const cleanup = () => {
      env?.win.removeEventListener('online', onOnline);
      signal.removeEventListener('abort', onAbort);
    };
    const onOnline = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    env?.win.addEventListener('online', onOnline);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
