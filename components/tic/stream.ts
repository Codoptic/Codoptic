import { readSseStream } from '@/lib/code-space/client/sseStream';
import type { StreamEvent } from './liveTypes';

/** Waits 1, 2, 4, 8, then 15 seconds between attempts to open the stream again. */
export function retryDelayMs(attempt: number): number {
  return Math.min(15_000, 1_000 * 2 ** Math.min(Math.max(attempt, 0), 4));
}

export function isStreamEvent(value: unknown): value is StreamEvent {
  const type = value && typeof value === 'object' ? (value as { type?: unknown }).type : undefined;
  return type === 'view' || type === 'delta' || type === 'step';
}

/** Reads one stream until the server closes it. Throws when it cannot open, or when the read fails. */
export async function followStream(url: string, signal: AbortSignal, onEvent: (event: StreamEvent) => void): Promise<void> {
  const response = await fetch(url, { cache: 'no-store', headers: { accept: 'text/event-stream' }, signal });
  if (!response.ok || !response.body) throw new Error(`Stream answered ${response.status}`);
  await readSseStream(response.body, {
    signal,
    onEvent: (data) => {
      if (isStreamEvent(data)) onEvent(data);
    },
  });
}

/** Resolves after `ms`, or at once when the signal stops. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
