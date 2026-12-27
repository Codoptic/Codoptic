import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteRecord, listRecords, loadRecord, MAX_RECORD_BYTES, newRecordId, saveRecord } from '../store';
import type { ResearchRecord } from '../types';

let dir: string;
let previous: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'research-store-'));
  previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

function record(overrides: Partial<ResearchRecord> = {}): ResearchRecord {
  const now = Date.now();
  return {
    id: newRecordId(),
    question: 'Which library?',
    title: 'Which library',
    status: 'complete',
    stage: 'done',
    stopped: false,
    createdAt: now,
    updatedAt: now,
    pid: process.pid,
    outOfScope: [],
    lanes: [],
    sources: [],
    findings: [],
    claims: [],
    check: null,
    markdown: '# Report',
    markedMarkdown: '# Report',
    timings: {},
    ...overrides,
  };
}

describe('report store', () => {
  it('saves and loads a report, and keeps the source passages', async () => {
    const r = record({ sources: [{ n: 1, kind: 'web', title: 'Docs', address: 'https://example.com/a', date: '2026-01-02', status: 'read', passages: 'Text here', lanes: ['l1'] }] });
    await saveRecord(r);
    const loaded = await loadRecord(r.id);
    expect(loaded?.sources[0]?.passages).toBe('Text here');
    expect(loaded?.question).toBe('Which library?');
  });

  it('writes one file and no temporary files left behind', async () => {
    const r = record();
    await saveRecord(r);
    const names = await readdir(path.join(dir, 'research'));
    expect(names.sort()).toEqual([`${r.id}.json`, `${r.id}.summary.json`].sort());
  });

  it('refuses a malformed id, so a request cannot reach another file', async () => {
    expect(await loadRecord('../../etc/passwd')).toBeNull();
    await expect(deleteRecord('abc')).rejects.toThrow('There is no such report.');
  });

  it('refuses a report over the size cap and writes nothing', async () => {
    const r = record({ markdown: 'x'.repeat(MAX_RECORD_BYTES + 10) });
    await expect(saveRecord(r)).rejects.toThrow('too large');
    expect(await loadRecord(r.id)).toBeNull();
  });

  it('shows a report whose writing process has gone as partial, with what was found kept', async () => {
    const r = record({ status: 'running', stage: 'researching', pid: 999_999_999, sources: [{ n: 1, kind: 'web', title: 'T', address: 'https://e.com', date: null, status: 'read', passages: 'p', lanes: [] }] });
    await saveRecord(r);
    const loaded = await loadRecord(r.id);
    expect(loaded?.status).toBe('partial');
    expect(loaded?.stopped).toBe(true);
    expect(loaded?.sources).toHaveLength(1);
  });

  it('rebuilds a partial report from what was stored when the process is gone, and shows no lane as running', async () => {
    const finding = { id: 'F1', statement: 'Latency fell 40%.', quote: 'Latency fell 40%', source: 1, lane: 'L1' };
    const r = record({
      status: 'running', stage: 'researching', pid: 999_999_999, markdown: '', markedMarkdown: '',
      sources: [{ n: 1, kind: 'web', title: 'T', address: 'https://e.com', date: null, status: 'read', passages: 'p', lanes: ['L1'] }],
      lanes: [{ id: 'L1', question: 'How much?', settles: 'x', firstQueries: [], state: 'running', rounds: 1, pagesRead: 0, note: undefined, origin: 'plan' }],
      findings: [finding] as unknown as ResearchRecord['findings'],
    });
    await saveRecord(r);
    const loaded = await loadRecord(r.id);
    expect(loaded?.status).toBe('partial');
    expect(loaded?.markdown).toContain('Latency fell 40%.');
    expect(loaded?.lanes.some((l) => l.state === 'running')).toBe(false);
  });

  it('lists newest first with counts, and skips files that are not reports', async () => {
    const older = record({ createdAt: 1_000, question: 'old' });
    const newer = record({ createdAt: 2_000, question: 'new' });
    await saveRecord(older);
    await saveRecord(newer);
    await writeFile(path.join(dir, 'research', 'notes.json'), '{"not":"a report"}');
    const list = await listRecords();
    expect(list.map((item) => item.question)).toEqual(['new', 'old']);
    expect(list[0]).toMatchObject({ sourceCount: 0, claimCount: 0 });
  });

  it('deletes a report and reports whether one was there', async () => {
    const r = record();
    await saveRecord(r);
    expect(await deleteRecord(r.id)).toBe(true);
    expect(await loadRecord(r.id)).toBeNull();
    expect(await deleteRecord(r.id)).toBe(false);
  });
});
