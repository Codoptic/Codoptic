import { promises as fs } from 'node:fs';
import { refreshScheduler } from './scheduler';
import { addSchedule, ScheduleInputSchema, SchedulePatchSchema, findSchedule, inputFields, mutateSchedule, removeSchedule, toView, type ScheduleInput } from './store';
import { nextOccurrence } from './timing';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

/**
 * Makes, edits and removes schedules. The laptop's routes and the phone's settings page both save through here, so the
 * same checks apply wherever a schedule is set. Each result is a plain value a route turns into a response.
 */

export type SaveResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

/** The schedule's fields from a form or a request body, checked the same way for both. */
export function parseScheduleInput(body: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const parsed = ScheduleInputSchema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: requestProblem(parsed.error) };
}

/** Makes a schedule. Its first due time is worked out here, so a time that has already passed is refused. */
export async function createSchedule(input: ScheduleInput) {
  const guarded = guardPath(input.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) return { ok: false as const, status: 400, error: 'Pick a project that is open in Code Space.' };
  const now = Date.now();
  const firstDue = nextOccurrence(input.timing, now, now);
  if (input.enabled && firstDue === null) return { ok: false as const, status: 400, error: 'That time has already passed. Pick a later time.' };
  const record = await addSchedule({ ...input, projectRoot: guarded.resolved, createdAt: now, updatedAt: now, anchorAt: now, nextRunAt: input.enabled ? firstDue : null });
  await refreshScheduler();
  return { ok: true as const, value: toView(record) };
}

/** Changes a schedule. A new timing starts its count again; turning it on picks the next due time after now. */
export async function updateSchedule(id: string, patch: unknown): Promise<SaveResult<ReturnType<typeof toView>>> {
  const parsedPatch = SchedulePatchSchema.safeParse(patch);
  if (!parsedPatch.success) return { ok: false, status: 400, error: requestProblem(parsedPatch.error) };
  const existing = await findSchedule(id);
  if (!existing) return { ok: false, status: 404, error: 'That schedule does not exist. It may have been deleted.' };
  // goal: null clears the goal; an absent goal keeps the one there is.
  const { goal, ...changes } = parsedPatch.data;
  const goalChange = goal === null ? { goal: undefined } : goal === undefined ? {} : { goal };
  const merged = ScheduleInputSchema.safeParse({ ...inputFields(existing), ...changes, ...goalChange, projectRoot: existing.projectRoot, projectName: existing.projectName });
  if (!merged.success) return { ok: false, status: 400, error: requestProblem(merged.error) };
  const now = Date.now();
  const timingChanged = JSON.stringify(merged.data.timing) !== JSON.stringify(existing.timing);
  const anchorAt = timingChanged ? now : existing.anchorAt;
  let nextRunAt: number | null = null;
  if (merged.data.enabled) {
    const keep = !timingChanged && existing.enabled && existing.nextRunAt !== null;
    nextRunAt = keep ? existing.nextRunAt : nextOccurrence(merged.data.timing, now, anchorAt);
    if (nextRunAt === null) return { ok: false, status: 400, error: 'That time has already passed. Pick a later time.' };
  }
  const updated = await mutateSchedule(existing.projectRoot, id, (record) => {
    Object.assign(record, merged.data, { anchorAt, nextRunAt });
  });
  if (!updated) return { ok: false, status: 404, error: 'That schedule does not exist. It may have been deleted.' };
  await refreshScheduler();
  return { ok: true, value: toView(updated) };
}

/** Deletes a schedule. A run already going keeps going; deleting only stops future runs. */
export async function deleteSchedule(id: string): Promise<SaveResult<true>> {
  const existing = await findSchedule(id);
  if (!existing) return { ok: false, status: 404, error: 'That schedule does not exist. It may have been deleted.' };
  await removeSchedule(existing.projectRoot, id);
  await refreshScheduler();
  return { ok: true, value: true };
}
