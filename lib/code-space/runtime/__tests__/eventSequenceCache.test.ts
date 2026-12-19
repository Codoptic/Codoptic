import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonlEventStore } from '../eventStore';
import { createAgentEvent } from '../events';

// The sequence cache holds one number per run. It must not grow with every run a process has ever seen (audit F22, F23).
// An evicted run's next sequence is read back from its file, so the numbers still run on without a gap.

let tmpDir: string | null = null;

afterEach(async () => {
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

describe('event sequence cache (audit F22, F23)', () => {
  it('stays within its bound after many runs', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-seq-'));
    const store = new JsonlEventStore(tmpDir);
    for (let index = 0; index < 300; index += 1) {
      await store.append(createAgentEvent({ type: 'run.created', runId: `run-${index}`, payload: {} }));
    }
    expect(store.sequenceCacheSize()).toBeLessThanOrEqual(256);
  }, 60_000);

  it('keeps numbering without a gap for a run whose number was evicted', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-seq-'));
    const store = new JsonlEventStore(tmpDir);
    await store.append(createAgentEvent({ type: 'run.created', runId: 'old', payload: {} }));
    await store.append(createAgentEvent({ type: 'run.started', runId: 'old', payload: {} }));
    for (let index = 0; index < 300; index += 1) {
      await store.append(createAgentEvent({ type: 'run.created', runId: `filler-${index}`, payload: {} }));
    }
    await store.append(createAgentEvent({ type: 'run.completed', runId: 'old', payload: {} }));
    const events = await store.list('old');
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3]);
  }, 60_000);
});
