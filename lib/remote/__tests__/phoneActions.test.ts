import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  changeAccess: vi.fn(async (full: boolean) => ({ full, possible: true, changedAt: 1, released: 0 })),
  pauseAll: vi.fn(async (paused: boolean) => ({ paused })), start: vi.fn(async (_input: Record<string, unknown>) => ({ ok: true, runId: 'run:2' })), next: vi.fn(async () => ({ ok: true, runId: 'run:3' })), live: false,
  record: { id: 's', name: 'Nightly', projectRoot: '/p', projectName: 'p', enabled: false, nextRunAt: null as number | null, anchorAt: 0, createdAt: 0, timing: { kind: 'daily', time: '02:00' } as Record<string, unknown> },
}));
vi.mock('@/lib/code-space/runtime/changeAccess', () => ({ changeAccess: m.changeAccess }));
vi.mock('@/lib/code-space/runtime/pauseAll', () => ({ pauseAll: m.pauseAll }));
vi.mock('@/lib/code-space/runtime/schedules/scheduler', () => ({ refreshScheduler: vi.fn(async () => undefined), runScheduleNow: vi.fn(async (id: string) => (id === 's' ? { ok: true } : { ok: false, status: 404, error: 'No such schedule.' })) }));
vi.mock('@/lib/code-space/runtime/schedules/store', () => ({
  listAllSchedules: async () => [m.record],
  findSchedule: async (id: string) => (id === 's' ? m.record : null),
  mutateSchedule: async (_root: string, _id: string, change: (record: typeof m.record) => void) => { change(m.record); return m.record; },
}));
const { phoneSchedules, startSchedule, switchSchedule } = await import('../schedules');
const { ActSchema, StartSchema, act } = await import('../actions');
const requestId = 'request-12345678';

describe('schedules and pausing from the phone', () => {
  beforeEach(() => { Object.assign(m.record, { enabled: false, nextRunAt: null, timing: { kind: 'daily', time: '02:00' } }); });

  it('turns a schedule on with its next time, keeps that time when it was on already, and off again', async () => {
    expect((await switchSchedule('s', true)).ok).toBe(true);
    expect(m.record.nextRunAt).toBeGreaterThan(Date.now());
    expect((await phoneSchedules())[0]).toMatchObject({ name: 'Nightly', on: true, when: 'Every day at 02:00', nextRunAt: m.record.nextRunAt });
    m.record.nextRunAt = 123;
    await switchSchedule('s', true);
    expect(m.record.nextRunAt).toBe(123);
    await switchSchedule('s', false);
    expect(m.record).toMatchObject({ enabled: false, nextRunAt: null });
  });

  it('says so when a one-off time has passed or the schedule is gone', async () => {
    m.record.timing = { kind: 'once', at: '2020-01-01T02:00' };
    expect(await switchSchedule('s', true)).toMatchObject({ ok: false });
    expect(await switchSchedule('x', true)).toMatchObject({ ok: false, code: 'gone' });
    expect(await startSchedule('x')).toMatchObject({ ok: false, said: 'No such schedule.' });
    expect(await startSchedule('s')).toMatchObject({ ok: true });
  });

  it('pauses and resumes everything', async () => {
    expect(await act(ActSchema.parse({ do: 'pause', requestId, paused: true }), {} as never)).toMatchObject({ ok: true });
    expect(m.pauseAll).toHaveBeenCalledWith(true);
  });

  it('turns Full access on only with the passkey for exactly that, and off without one', async () => {
    const ask = (full: boolean) => ActSchema.parse({ do: 'access', requestId, full, toolCallId: 'full-access' });
    expect(await act(ask(true), null)).toMatchObject({ ok: false, code: 'confirm' });
    expect(await act(ask(true), 'some-other-call')).toMatchObject({ ok: false, code: 'confirm' });
    expect(m.changeAccess).not.toHaveBeenCalled();
    expect(await act(ask(true), 'full-access')).toMatchObject({ ok: true });
    expect(await act(ask(false), null)).toMatchObject({ ok: true });
    expect(m.changeAccess.mock.calls).toEqual([[true], [false]]);
    expect(ActSchema.safeParse({ do: 'access', requestId, full: true, toolCallId: 'x' }).success).toBe(false);
  });

  it('lets phone edits through only with the passkey, and reviews them without one', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'phone-policy-act-'));
    const saved = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = dir;
    const { setPhonePolicy, phonePolicy } = await import('../phonePolicy');
    setPhonePolicy('manual');
    expect(await act(ActSchema.parse({ do: 'policy', requestId, policy: 'auto' }), null)).toMatchObject({ ok: false, code: 'confirm' });
    expect(phonePolicy()).toBe('manual');
    expect(await act(ActSchema.parse({ do: 'policy', requestId, policy: 'auto', toolCallId: 'changes-auto' }), 'changes-auto')).toMatchObject({ ok: true });
    expect(phonePolicy()).toBe('auto');
    expect(await act(ActSchema.parse({ do: 'policy', requestId, policy: 'manual' }), null)).toMatchObject({ ok: true });
    expect(phonePolicy()).toBe('manual');
    rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = saved;
  });

  it('checks what the phone sends', () => {
    expect(ActSchema.safeParse({ do: 'schedule', requestId, id: 's', on: 'yes' }).success).toBe(false);
    expect(ActSchema.safeParse({ do: 'fork', requestId, runId: 'r1' }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'move', requestId, sessionId: 's1', project: 'abcdabcdabcdabcd' }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'move', requestId, sessionId: 's1' }).success).toBe(false);
    expect(ActSchema.safeParse({ do: 'compact', requestId, runId: 'r1', cut: { side: 'upTo', role: 'user', text: 'Fix the login' } }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'compact', requestId, runId: 'r1', cut: { side: 'upTo', role: 'user' } }).success).toBe(false);
    const start = { requestId, project: 'p', prompt: 'x', mode: 'code', goal: true };
    expect(StartSchema.safeParse({ ...start, hours: 72 }).success).toBe(true);
    expect(StartSchema.safeParse({ ...start, hours: 5000 }).success).toBe(false);
    expect(StartSchema.safeParse({ ...start, images: [{ mediaType: 'text/html', data: 'aGk=' }] }).success).toBe(false);
  });
});
