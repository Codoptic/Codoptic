import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonlEventStore, moveLegacyEventLogs } from '../eventStore';

// Event logs live in the state folder, move there from the old place without losing any, and go with a removed conversation only.

let dir: string;
const NAMES = ['CODE_SPACE_EVENT_STORE_DIR', 'CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-event-logs-'));
  delete process.env.CODE_SPACE_EVENT_STORE_DIR;
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
});
afterEach(async () => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('where the event logs live', () => {
  it('is the state folder, not the folder the server was started from', async () => {
    const store = new JsonlEventStore();
    await store.emit({ type: 'run.started', sessionId: 's-here', runId: 'run-here', payload: {} });
    const files = await readdir(path.join(dir, 'state', '_events'));
    expect(files).toEqual(['run-here.jsonl']);
  });
});

describe('moving the logs from the old place', () => {
  it('moves every log across without overwriting one already there, and keeps the old one when it cannot', async () => {
    const legacy = path.join(dir, 'old', 'events');
    const target = path.join(dir, 'state', '_events');
    await mkdir(legacy, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(legacy, 'run-a.jsonl'), '{"sequence":1}\n');
    await writeFile(path.join(legacy, 'run-a.seg-1.jsonl'), '{"sequence":0}\n');
    await writeFile(path.join(legacy, 'run-b.jsonl'), 'old\n');
    await writeFile(path.join(target, 'run-b.jsonl'), 'new\n');
    expect(await moveLegacyEventLogs(legacy, target)).toBe(2);
    expect((await readdir(target)).sort()).toEqual(['run-a.jsonl', 'run-a.seg-1.jsonl', 'run-b.jsonl']);
    expect(await readdir(legacy)).toEqual(['run-b.jsonl']);
    expect(await readFileText(path.join(target, 'run-b.jsonl'))).toBe('new\n');
  });
});

describe('removing a conversation', () => {
  it('takes the logs of its runs, and no other', async () => {
    const store = new JsonlEventStore(path.join(dir, 'state', '_events'), { segmentBytes: 64 });
    for (let i = 0; i < 4; i += 1) await store.emit({ type: 'run.started', sessionId: 's-gone', runId: 'run-gone', payload: { i, pad: 'x'.repeat(40) } });
    await store.emit({ type: 'run.started', sessionId: 's-kept', runId: 'run-kept', payload: {} });
    await store.emit({ type: 'run.started', runId: 'run-unowned', payload: {} });
    expect(await store.removeLogsOf(['s-gone'])).toBeGreaterThan(0);
    const left = (await readdir(path.join(dir, 'state', '_events'))).sort();
    expect(left.some((name) => name.startsWith('run-gone'))).toBe(false);
    expect(left).toContain('run-kept.jsonl');
    expect(left).toContain('run-unowned.jsonl');
    expect((await store.list('run-kept')).map((event) => event.sequence)).toEqual([1]);
    await stat(path.join(dir, 'state', '_events', 'run-kept.jsonl'));
  });
});

async function readFileText(file: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(file, 'utf8');
}
