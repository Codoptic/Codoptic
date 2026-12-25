import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/code-space/runs/[runId]/route';
import { RunRecorder } from '@/lib/code-space/runtime/runIndex';

// The record is written by the same recorder the runtime uses, into a scratch state folder.
const made: string[] = [];
const RUN = 'run:1700000000002:zz9';
const get = (runId: string, query = '') =>
  GET(new Request(`http://127.0.0.1/api/code-space/runs/${encodeURIComponent(runId)}${query}`), { params: Promise.resolve({ runId }) });

beforeAll(async () => {
  const state = mkdtempSync(path.join(os.tmpdir(), 'run-get-state-'));
  const events = mkdtempSync(path.join(os.tmpdir(), 'run-get-events-'));
  made.push(state, events);
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODE_SPACE_EVENT_STORE_DIR = events;
  const recorder = new RunRecorder({ runId: RUN, sessionId: 's1', projectRoot: '/tmp/p', projectName: 'p', mode: 'code', request: 'Add a test\nmore' });
  await recorder.close(false);
});

afterAll(() => {
  for (const item of made) rmSync(item, { recursive: true, force: true });
});

describe('GET /api/code-space/runs/[runId]', () => {
  it('returns the run record and a summary', async () => {
    const response = await get(RUN);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { run: Record<string, unknown>; approvals: unknown[]; summary: Record<string, unknown> };
    expect(body.run).toMatchObject({ runId: RUN, title: 'Add a test', mode: 'code', live: false });
    expect(body.run).not.toHaveProperty('pid');
    expect(body.approvals).toEqual([]);
    expect(body.summary).toMatchObject({ lastSequence: 0, latestSummary: null, changedFiles: [], checks: [] });
  });

  it('leaves the summary out when asked for the record alone', async () => {
    const body = (await (await get(RUN, '?summary=0')).json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('summary');
    expect(body).toHaveProperty('run');
  });

  it('refuses a malformed run id and answers 404 for a run that does not exist', async () => {
    expect((await get('..%2Fetc')).status).toBe(400);
    expect((await get('run:1:%2e%2e')).status).toBe(400);
    const missing = await get('run:1700000000009:none');
    expect(missing.status).toBe(404);
    expect(JSON.stringify(await missing.json())).not.toContain(os.tmpdir());
  });
});
