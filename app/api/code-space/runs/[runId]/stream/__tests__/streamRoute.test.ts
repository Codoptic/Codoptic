import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCodeSpaceStore } from '@/lib/code-space/runtime/serverStore';
import { getEventStore } from '@/lib/code-space/runtime/eventStore';
import { GET } from '../route';

// Long-horizon audit, group C (F15): a run that has just finished or been cancelled must not be reported as
// "the server restarted". The failure event is written only for a run the store still shows as running or queued.

let dir: string;
const envBefore = { events: process.env.CODE_SPACE_EVENT_STORE_DIR, store: process.env.CODE_SPACE_SERVER_STORE_PATH };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'stream-route-'));
  process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(dir, 'events');
  process.env.CODE_SPACE_SERVER_STORE_PATH = path.join(dir, 'store.json');
});

afterEach(async () => {
  if (envBefore.events === undefined) delete process.env.CODE_SPACE_EVENT_STORE_DIR;
  else process.env.CODE_SPACE_EVENT_STORE_DIR = envBefore.events;
  if (envBefore.store === undefined) delete process.env.CODE_SPACE_SERVER_STORE_PATH;
  else process.env.CODE_SPACE_SERVER_STORE_PATH = envBefore.store;
  await rm(dir, { recursive: true, force: true });
});

async function openRun(runId: string, status: string): Promise<void> {
  await getEventStore().emit({ type: 'run.created', projectId: 'p', sessionId: 's', runId, payload: {} });
  await getEventStore().emit({ type: 'run.started', projectId: 'p', sessionId: 's', runId, payload: {} });
  await getCodeSpaceStore().upsert('runs', {
    id: runId, sessionId: 's', projectId: 'p', status, mode: 'code', autonomy: 'approval_required', prompt: 'x', createdAt: 1, updatedAt: 1,
  } as never);
}

async function callRoute(runId: string): Promise<void> {
  const response = await GET(new Request(`http://localhost/api/code-space/runs/${runId}/stream`), { params: Promise.resolve({ runId }) });
  await response.body?.cancel();
}

describe('run stream after a stop race (audit F15)', () => {
  it('does not report a restart for a run the store shows as cancelled', async () => {
    await openRun('run-cancelled', 'cancelled');
    await callRoute('run-cancelled');
    const types = (await getEventStore().list('run-cancelled')).map((event) => event.type);
    expect(types).not.toContain('run.failed');
  });

  it('reports an interrupted run that the store still shows as running', async () => {
    await openRun('run-orphan', 'running');
    await callRoute('run-orphan');
    const types = (await getEventStore().list('run-orphan')).map((event) => event.type);
    expect(types).toContain('run.failed');
  });
});
