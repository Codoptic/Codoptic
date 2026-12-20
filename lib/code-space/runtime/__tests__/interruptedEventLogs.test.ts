import { mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonlEventStore } from '../eventStore';

// QA pass 3 X10: a run killed by a restart was marked failed in the run record at boot, but its event log only got `run.failed` when
// somebody next streamed it, so anything that polls the log saw a run that just stops. At boot the logs are ended too, including those of
// runs the run registry no longer lists.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'interrupted-events-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const MESSAGE = 'The server restarted before this run finished.';

describe('ending the event logs of runs a restart interrupted', () => {
  it('appends run.failed to a log that stops without a terminal event, and leaves finished logs alone', async () => {
    const store = new JsonlEventStore(dir);
    await store.emit({ type: 'run.started', projectId: 'p', sessionId: 's', runId: 'open', payload: {} });
    await store.emit({ type: 'run.started', projectId: 'p', sessionId: 's', runId: 'done', payload: {} });
    await store.emit({ type: 'run.completed', projectId: 'p', sessionId: 's', runId: 'done', payload: {} });
    await store.emit({ type: 'run.started', projectId: 'p', sessionId: 's', runId: 'cancelled', payload: {} });
    await store.emit({ type: 'run.cancelled', projectId: 'p', sessionId: 's', runId: 'cancelled', payload: {} });

    const count = await store.endUnfinishedRuns({ startedBefore: Date.now() + 60_000, message: MESSAGE });
    expect(count).toBe(1);
    const open = await store.list('open');
    expect(open.at(-1)).toMatchObject({ type: 'run.failed', projectId: 'p', sessionId: 's', payload: { message: MESSAGE } });
    expect((await store.list('done')).at(-1)?.type).toBe('run.completed');
    expect((await store.list('cancelled')).at(-1)?.type).toBe('run.cancelled');
  });

  it('is idempotent: a second pass finds nothing left to end', async () => {
    const store = new JsonlEventStore(dir);
    await store.emit({ type: 'run.started', runId: 'open', payload: {} });
    expect(await store.endUnfinishedRuns({ startedBefore: Date.now() + 60_000, message: MESSAGE })).toBe(1);
    expect(await store.endUnfinishedRuns({ startedBefore: Date.now() + 60_000, message: MESSAGE })).toBe(0);
  });

  it('does not touch a log written after the process started, since that run is live', async () => {
    const store = new JsonlEventStore(dir);
    await store.emit({ type: 'run.started', runId: 'live', payload: {} });
    expect(await store.endUnfinishedRuns({ startedBefore: Date.now() - 60_000, message: MESSAGE })).toBe(0);
    expect((await store.list('live')).at(-1)?.type).toBe('run.started');
  });

  it('skips a run the caller knows has finished (a Stop that had not written its last event), and covers a run no record lists', async () => {
    const store = new JsonlEventStore(dir);
    await store.emit({ type: 'run.started', runId: 'stopped', payload: {} });
    await store.emit({ type: 'run.started', runId: 'unlisted', payload: {} });
    const old = new Date(Date.now() - 120_000);
    for (const id of ['stopped', 'unlisted']) await utimes(path.join(dir, `${id}.jsonl`), old, old);
    const count = await store.endUnfinishedRuns({ startedBefore: Date.now(), message: MESSAGE, isFinished: (runId) => runId === 'stopped' });
    expect(count).toBe(1);
    expect((await store.list('stopped')).at(-1)?.type).toBe('run.started');
    expect((await store.list('unlisted')).at(-1)?.type).toBe('run.failed');
  });

  it('reads only sealed or active run files and ignores other files in the folder', async () => {
    const store = new JsonlEventStore(dir);
    await store.emit({ type: 'run.started', runId: 'open', payload: {} });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'notes.txt'), 'not a log');
    await writeFile(path.join(dir, 'broken.jsonl'), 'not json at all\n');
    expect(await store.endUnfinishedRuns({ startedBefore: Date.now() + 60_000, message: MESSAGE })).toBe(1);
  });
});
