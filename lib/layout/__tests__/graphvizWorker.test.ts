import { afterEach, describe, expect, it, vi } from 'vitest';

/** A worker that never answers, so every request ends by timeout. */
class SilentWorker {
  static created: SilentWorker[] = [];
  terminated = false;
  constructor() {
    SilentWorker.created.push(this);
  }
  addEventListener() {}
  removeEventListener() {}
  postMessage() {}
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  SilentWorker.created = [];
});

describe('graphviz worker lifecycle', () => {
  it('fails every request a reset strands, and stale timeouts never kill the next worker', async () => {
    vi.stubGlobal('Worker', SilentWorker);
    const { layoutWithGraphviz } = await import('../graphviz');
    const diagram = { meta: {}, groups: [], nodes: [], edges: [], roots: [], diagnostics: [] } as never;
    const opts = {} as never;

    const fast = layoutWithGraphviz(diagram, opts, 20);
    const slow = layoutWithGraphviz(diagram, opts, 5_000);
    await expect(fast).rejects.toThrow(/timed out/);
    // The slow request shared the reset worker: it fails now instead of hanging for 5s.
    await expect(slow).rejects.toThrow(/restarted/);

    const next = layoutWithGraphviz(diagram, opts, 60);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(SilentWorker.created).toHaveLength(2);
    expect(SilentWorker.created[1]!.terminated).toBe(false);
    await expect(next).rejects.toThrow(/timed out/);
  });
});
