import { refreshScheduler } from '@/lib/code-space/runtime/schedules/scheduler';
import { SchedulePatchSchema, ScheduleInputSchema, findSchedule, inputFields, mutateSchedule, removeSchedule, toView } from '@/lib/code-space/runtime/schedules/store';
import { nextOccurrence } from '@/lib/code-space/runtime/schedules/timing';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** Changes a schedule. A new timing starts its count again; turning it on picks the next due time after now. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  if (read.value && typeof read.value === 'object' && 'apiKey' in read.value) {
    return Response.json({ error: 'A schedule never stores an API key. Its runs use the key already set up on this Mac.' }, { status: 400 });
  }
  const patch = SchedulePatchSchema.safeParse(read.value);
  if (!patch.success) return Response.json({ error: patch.error.issues[0]?.message ?? 'The change is not valid.' }, { status: 400 });
  const existing = await findSchedule(id);
  if (!existing) return Response.json({ error: 'That schedule does not exist. It may have been deleted.' }, { status: 404 });
  // goal: null clears the goal; an absent goal keeps the one there is.
  const { goal, ...changes } = patch.data;
  const goalChange = goal === null ? { goal: undefined } : goal === undefined ? {} : { goal };
  const merged = ScheduleInputSchema.safeParse({ ...inputFields(existing), ...changes, ...goalChange, projectRoot: existing.projectRoot, projectName: existing.projectName });
  if (!merged.success) return Response.json({ error: merged.error.issues[0]?.message ?? 'The change is not valid.' }, { status: 400 });
  const now = Date.now();
  const timingChanged = JSON.stringify(merged.data.timing) !== JSON.stringify(existing.timing);
  const anchorAt = timingChanged ? now : existing.anchorAt;
  let nextRunAt: number | null = null;
  if (merged.data.enabled) {
    const keep = !timingChanged && existing.enabled && existing.nextRunAt !== null;
    nextRunAt = keep ? existing.nextRunAt : nextOccurrence(merged.data.timing, now, anchorAt);
    if (nextRunAt === null) return Response.json({ error: 'That time has already passed. Pick a later time.' }, { status: 400 });
  }
  const updated = await mutateSchedule(existing.projectRoot, id, (record) => {
    Object.assign(record, merged.data, { anchorAt, nextRunAt });
  });
  if (!updated) return Response.json({ error: 'That schedule does not exist. It may have been deleted.' }, { status: 404 });
  await refreshScheduler();
  return Response.json({ schedule: toView(updated) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const existing = await findSchedule(id);
  if (!existing) return Response.json({ error: 'That schedule does not exist. It may have been deleted.' }, { status: 404 });
  // A run already going keeps going; deleting only stops future runs.
  await removeSchedule(existing.projectRoot, id);
  await refreshScheduler();
  return Response.json({ ok: true });
}
