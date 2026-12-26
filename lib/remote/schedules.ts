import { refreshScheduler, runScheduleNow } from '@/lib/code-space/runtime/schedules/scheduler';
import { findSchedule, listAllSchedules, mutateSchedule } from '@/lib/code-space/runtime/schedules/store';
import { describeTiming, nextOccurrence } from '@/lib/code-space/runtime/schedules/timing';
import { redactSecretsDeep } from '@/lib/security/secrets';
import type { ActResult, PhoneSchedule } from './types';

/** Schedules as the phone sees them: when each runs, how the last one went, on or off, and run it now. They are made and edited on the Mac. */

export async function phoneSchedules(): Promise<PhoneSchedule[]> {
  const records = await listAllSchedules();
  return redactSecretsDeep(records.sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity)).map((record) => ({
    id: record.id, name: record.name, project: record.projectName, when: describeTiming(record.timing), on: record.enabled, running: Boolean(record.activeOwner),
    nextRunAt: record.enabled ? record.nextRunAt : null, lastRunAt: record.lastRunAt, lastResult: record.lastResult, lastRunId: record.lastRunId,
  }))) as PhoneSchedule[];
}

const gone: ActResult = { ok: false, code: 'gone', said: 'That schedule is no longer there.' };

export async function switchSchedule(id: string, on: boolean): Promise<ActResult> {
  const found = await findSchedule(id);
  if (!found) return gone;
  const next = on ? nextOccurrence(found.timing, Date.now(), found.anchorAt) : null;
  if (on && next === null) return { ok: false, code: 'not_possible', said: 'Its time has passed. Set a new one on your Mac.' };
  const saved = await mutateSchedule(found.projectRoot, id, (record) => {
    // Already on: its due time stays.
    if (on && record.enabled && record.nextRunAt !== null) return false;
    record.enabled = on;
    record.nextRunAt = next;
  });
  if (!saved) return gone;
  await refreshScheduler();
  return { ok: true, said: on ? 'The schedule is on.' : 'The schedule is off. A run already going carries on.' };
}

export async function startSchedule(id: string): Promise<ActResult> {
  const result = await runScheduleNow(id);
  return result.ok ? { ok: true, said: 'Started. It shows in the list in a moment.' } : { ok: false, code: 'not_started', said: result.error };
}
