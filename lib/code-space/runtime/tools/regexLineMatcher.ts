import { Worker } from 'node:worker_threads';

/**
 * Runs a model-supplied regex over a file's lines in a worker thread, so the search can stop it (audit SR-4).
 * A synchronous `RegExp.test` cannot be interrupted, and a catastrophic pattern on one long line would hold
 * the server for as long as the engine runs. Terminating the worker is the only reliable stop.
 */

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const rx = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', (lines) => {
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = rx.exec(lines[i]);
    if (match) hits.push([i, match.index]);
  }
  parentPort.postMessage(hits);
});
`;

/** A matching line: its index in the file, and where the first match starts within it. */
export type LineHit = { index: number; at: number };

export class RegexLineMatcher {
  private worker: Worker | null = null;

  constructor(
    private readonly source: string,
    private readonly flags: string,
  ) {}

  /**
   * Matching lines for `lines`, or `null` when `timeoutMs` passes first or `signal` aborts. A timed-out or
   * aborted worker is terminated; the caller should stop scanning. The pattern must already compile.
   */
  matchLines(lines: string[], timeoutMs: number, signal?: AbortSignal): Promise<LineHit[] | null> {
    if (timeoutMs <= 0 || signal?.aborted) return Promise.resolve(null);
    const worker = this.ensureWorker();
    return new Promise<LineHit[] | null>((resolve, reject) => {
      let settled = false;
      const finish = (value: LineHit[] | null | Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        worker.off('message', onMessage);
        worker.off('error', onError);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      const onMessage = (pairs: Array<[number, number]>) => finish(pairs.map(([index, at]) => ({ index, at })));
      const onError = (error: Error) => {
        this.dispose();
        finish(error);
      };
      const onAbort = () => {
        this.dispose();
        finish(null);
      };
      const timer = setTimeout(() => {
        this.dispose();
        finish(null);
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.postMessage(lines);
    });
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = null;
    if (worker) void worker.terminate();
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { source: this.source, flags: this.flags },
      });
      this.worker.unref();
    }
    return this.worker;
  }
}
