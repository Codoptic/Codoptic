import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteRecord, listRecords, newRecordId, saveRecord } from '../store';
import type { ResearchRecord } from '../types';

let dir: string;
let previous: string | undefined;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'research-list-'));
  previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

const folder = () => path.join(dir, 'research');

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
    sources: [{ n: 1, kind: 'web', title: 'A', address: 'https://a.test/', date: null, status: 'read', passages: 'x'.repeat(50_000), lanes: [] }],
    findings: [],
    claims: [],
    check: null,
    markdown: '# Which library\n\n' + 'y'.repeat(50_000),
    markedMarkdown: '',
    timings: {},
    ...overrides,
  };
}

describe('the list of reports', () => {
  it('lists from the small summary, without reading the whole report', async () => {
    const r = record();
    await saveRecord(r);
    // A report file that is no longer readable still lists, because the list reads the summary only.
    await writeFile(path.join(folder(), `${r.id}.json`), '{not json', 'utf8');
    const [item] = await listRecords();
    expect(item).toMatchObject({ id: r.id, title: 'Which library', status: 'complete', sourceCount: 1 });
  });

  it('carries no report text or passages in a list row', async () => {
    const r = record();
    await saveRecord(r);
    const [item] = await listRecords();
    expect(Object.keys(item!)).not.toEqual(expect.arrayContaining(['markdown', 'sources', 'findings', 'passages']));
  });

  it('writes the summary for a report saved before summaries existed', async () => {
    const r = record();
    await saveRecord(r);
    await unlink(path.join(folder(), `${r.id}.summary.json`));
    expect(await listRecords()).toHaveLength(1);
    await writeFile(path.join(folder(), `${r.id}.json`), '{not json', 'utf8');
    expect(await listRecords()).toHaveLength(1);
  });

  it('lists a report whose process has gone as partial', async () => {
    const r = record({ status: 'running', stage: 'researching', pid: 999_999_999 });
    await saveRecord(r);
    expect((await listRecords())[0]?.status).toBe('partial');
  });

  it('deletes the summary with the report', async () => {
    const r = record();
    await saveRecord(r);
    expect(await deleteRecord(r.id)).toBe(true);
    expect(await listRecords()).toEqual([]);
  });
});
