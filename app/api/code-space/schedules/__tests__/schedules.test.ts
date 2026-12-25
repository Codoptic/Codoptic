import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/code-space/schedules/route';
import { DELETE, PATCH } from '@/app/api/code-space/schedules/[id]/route';
import { POST as runNow } from '@/app/api/code-space/schedules/[id]/run/route';

// Route tests must not arm a real timer, which would start a real agent run once the schedule is due.
vi.mock('@/lib/code-space/runtime/schedules/scheduler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/runtime/schedules/scheduler')>()),
  refreshScheduler: vi.fn(async () => undefined),
}));

const made: string[] = [];
let project = '';
const body = (value: unknown) => new Request('http://127.0.0.1/api/code-space/schedules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
const patch = (id: string, value: unknown) => new Request(`http://127.0.0.1/api/code-space/schedules/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const valid = () => ({
  projectRoot: project,
  projectName: 'Demo',
  name: 'Nightly check',
  prompt: 'Run the tests and report',
  mode: 'code',
  autonomy: 'auto_safe_tools',
  providerId: 'freerouter',
  model: '',
  timing: { kind: 'daily', time: '09:00' },
  onlyWhenChanged: true,
  catchUp: false,
  enabled: true,
});

beforeAll(() => {
  const state = mkdtempSync(path.join(process.cwd(), '.tmp-schedule-state-'));
  made.push(state);
  project = mkdtempSync(path.join(process.cwd(), '.tmp-schedule-project-'));
  made.push(project);
  process.env.CODOPTIC_STATE_DIR = state;
});
afterAll(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe('the schedules routes', () => {
  it('makes a schedule with its first due time, and lists it without any key', async () => {
    const created = await POST(body(valid()));
    expect(created.status).toBe(201);
    const { schedule } = (await created.json()) as { schedule: { id: string; nextRunAt: number; running: boolean } };
    expect(schedule.nextRunAt).toBeGreaterThan(Date.now());
    expect(schedule.running).toBe(false);
    const listed = (await (await GET()).json()) as { schedules: Array<{ id: string }> };
    expect(listed.schedules.map((item) => item.id)).toContain(schedule.id);
    expect(JSON.stringify(listed)).not.toMatch(/apiKey/);
  });

  it('changes only what an edit sends: renaming a paused schedule leaves it paused, in its mode', async () => {
    const kept = { mode: 'ask', autonomy: 'suggest_only', model: 'some/model', onlyWhenChanged: true, catchUp: true, enabled: false };
    const { schedule } = (await (await POST(body({ ...valid(), ...kept }))).json()) as { schedule: { id: string } };
    const response = await PATCH(patch(schedule.id, { name: 'Renamed' }), ctx(schedule.id));
    expect(((await response.json()) as { schedule: unknown }).schedule).toMatchObject({ ...kept, name: 'Renamed', nextRunAt: null });
  });

  it('refuses an API key, and stores none', async () => {
    const response = await POST(body({ ...valid(), apiKey: 'sk-live-should-not-be-stored-123456' }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/never stores an API key/);
  });

  it('refuses an endpoint or any unknown field, strictly', async () => {
    const response = await POST(body({ ...valid(), endpoint: 'https://example.test' }));
    expect(response.status).toBe(400);
  });

  it('refuses a time that has already passed for a one-off', async () => {
    const response = await POST(body({ ...valid(), timing: { kind: 'once', at: '2001-01-01T09:00' } }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/already passed/);
  });

  it('refuses a bad clock time and a missing prompt', async () => {
    expect((await POST(body({ ...valid(), timing: { kind: 'daily', time: '9am' } }))).status).toBe(400);
    expect((await POST(body({ ...valid(), prompt: '   ' }))).status).toBe(400);
  });

  it('refuses a project folder that does not exist', async () => {
    const response = await POST(body({ ...valid(), projectRoot: path.join(process.cwd(), 'no-such-project-folder-xyz') }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toMatch(/no-such-project-folder/);
  });

  it('pauses and resumes a schedule, and changes its timing', async () => {
    const { schedule } = (await (await POST(body(valid()))).json()) as { schedule: { id: string } };
    const paused = await PATCH(patch(schedule.id, { enabled: false }), ctx(schedule.id));
    const pausedBody = (await paused.json()) as { schedule: { enabled: boolean; nextRunAt: number | null } };
    expect(pausedBody.schedule.enabled).toBe(false);
    expect(pausedBody.schedule.nextRunAt).toBeNull();
    const resumed = (await (await PATCH(patch(schedule.id, { enabled: true, timing: { kind: 'every', minutes: 15 } }), ctx(schedule.id))).json()) as { schedule: { nextRunAt: number; timing: unknown } };
    expect(resumed.schedule.timing).toEqual({ kind: 'every', minutes: 15 });
    expect(resumed.schedule.nextRunAt).toBeGreaterThan(Date.now());
  });

  it('refuses an edit that sends an API key, an unknown schedule, or a bad value', async () => {
    const { schedule } = (await (await POST(body(valid()))).json()) as { schedule: { id: string } };
    expect((await PATCH(patch(schedule.id, { apiKey: 'sk-live-123456789012' }), ctx(schedule.id))).status).toBe(400);
    expect((await PATCH(patch(schedule.id, { autonomy: 'godmode' }), ctx(schedule.id))).status).toBe(400);
    expect((await PATCH(patch('no-such-id', { enabled: false }), ctx('no-such-id'))).status).toBe(404);
  });

  it('answers 404 when running or deleting a schedule that is gone', async () => {
    expect((await runNow(new Request('http://127.0.0.1/x', { method: 'POST' }), ctx('gone'))).status).toBe(404);
    expect((await DELETE(new Request('http://127.0.0.1/x', { method: 'DELETE' }), ctx('gone'))).status).toBe(404);
  });

  it('deletes a schedule', async () => {
    const { schedule } = (await (await POST(body(valid()))).json()) as { schedule: { id: string } };
    expect((await DELETE(new Request('http://127.0.0.1/x', { method: 'DELETE' }), ctx(schedule.id))).status).toBe(200);
    const listed = (await (await GET()).json()) as { schedules: Array<{ id: string }> };
    expect(listed.schedules.map((item) => item.id)).not.toContain(schedule.id);
  });
});

describe('the goal on a schedule', () => {
  it('is set, kept on an unrelated edit, and cleared by goal: null', async () => {
    const { schedule } = (await (await POST(body({ ...valid(), goal: { condition: 'All tests pass' } }))).json()) as { schedule: { id: string; goal?: unknown } };
    expect(schedule.goal).toEqual({ condition: 'All tests pass' });
    const kept = (await (await PATCH(patch(schedule.id, { name: 'Renamed' }), ctx(schedule.id))).json()) as { schedule: { goal?: unknown } };
    expect(kept.schedule.goal).toEqual({ condition: 'All tests pass' });
    const cleared = (await (await PATCH(patch(schedule.id, { goal: null }), ctx(schedule.id))).json()) as { schedule: { goal?: unknown } };
    expect(cleared.schedule.goal).toBeUndefined();
  });
});
