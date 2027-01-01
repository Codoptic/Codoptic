// @vitest-environment node
/**
 * The music worker fails to load: the bed that is waiting on it is made on the page instead, so the preview still has music.
 * The fake Worker fires `error` when it is given a job, as a worker file that cannot load does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeBedBytes } from '@/lib/costudio/bedPlan';

class FailingWorker {
  static made = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FailingWorker.made++;
  }
  postMessage(): void {
    queueMicrotask(() => this.onerror?.());
  }
  terminate(): void {}
}

const input = { mood: 'warm' as const, seed: 7, seconds: 12, cuts: [0, 6] };

beforeEach(() => {
  FailingWorker.made = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the music worker failing', () => {
  it('makes the bed on the page for a job that was waiting on the worker', async () => {
    vi.stubGlobal('Worker', FailingWorker);
    const { composeOffPage } = await import('../bedSource');
    const bytes = await composeOffPage(input);
    const expected = await composeBedBytes(input);
    expect(bytes.byteLength).toBe(expected.byteLength);
    expect(FailingWorker.made).toBe(1);
  });

  it('does not start the worker again after it has failed', async () => {
    vi.stubGlobal('Worker', FailingWorker);
    const { composeOffPage } = await import('../bedSource');
    await composeOffPage(input);
    await composeOffPage(input);
    expect(FailingWorker.made).toBe(1);
  });
});
