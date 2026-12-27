import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveRecord } from '@/lib/research/store';
import type { ResearchRecord } from '@/lib/research/types';
import { POST } from '../[id]/action/route';

let dir: string;
let previous: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'research-route-'));
  previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

const ID = 'cccccccccccc';

function stored(status: ResearchRecord['status'], pid = 999_999_999): ResearchRecord {
  return {
    id: ID,
    question: 'q',
    title: 'q',
    status,
    stage: 'done',
    stopped: false,
    createdAt: 1,
    updatedAt: 1,
    pid,
    outOfScope: [],
    lanes: [],
    sources: [],
    findings: [],
    claims: [],
    check: null,
    markdown: '',
    markedMarkdown: '',
    timings: {},
  };
}

function call(id: string, body: unknown): Promise<Response> {
  const req = new Request(`http://codoptic-tests.invalid/api/research/${id}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ id }) });
}

describe('research actions', () => {
  it('refuses an unknown report', async () => {
    expect((await call(ID, { action: 'stop' })).status).toBe(404);
  });

  it('refuses a stop for a report that is not running', async () => {
    await saveRecord(stored('complete'));
    expect((await call(ID, { action: 'stop' })).status).toBe(409);
  });

  it('refuses an added question once the report is finished, and points to a follow-up', async () => {
    await saveRecord(stored('complete'));
    const res = await call(ID, { action: 'question', question: 'more?' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/not running/);
  });

  it('refuses a follow-up while the report is still running', async () => {
    await saveRecord(stored('running', process.pid));
    const res = await call(ID, { action: 'followup', question: 'more?' });
    expect(res.status).toBe(409);
  });

  it('refuses a body that is not one of the actions', async () => {
    await saveRecord(stored('complete'));
    expect((await call(ID, { action: 'delete everything' })).status).toBe(400);
  });
});
