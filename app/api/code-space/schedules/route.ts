import { promises as fs } from 'node:fs';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { refreshScheduler } from '@/lib/code-space/runtime/schedules/scheduler';
import { ScheduleInputSchema, addSchedule, listAllSchedules, toView } from '@/lib/code-space/runtime/schedules/store';
import { nextOccurrence } from '@/lib/code-space/runtime/schedules/timing';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/** Every schedule on this Mac, newest first. */
export async function GET() {
  const records = await listAllSchedules();
  records.sort((a, b) => b.createdAt - a.createdAt);
  return Response.json({ schedules: records.map(toView) });
}

/** Makes a schedule. Its first due time is worked out here, so the form cannot save a time that has already passed. */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  if (read.value && typeof read.value === 'object' && 'apiKey' in read.value) {
    return Response.json({ error: 'A schedule never stores an API key. Its runs use the key already set up on this Mac.' }, { status: 400 });
  }
  const parsed = ScheduleInputSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) return Response.json({ error: 'Pick a project that is open in Code Space.' }, { status: 400 });
  const now = Date.now();
  const firstDue = nextOccurrence(parsed.data.timing, now, now);
  if (parsed.data.enabled && firstDue === null) return Response.json({ error: 'That time has already passed. Pick a later time.' }, { status: 400 });
  const record = await addSchedule({
    ...parsed.data,
    projectRoot: guarded.resolved,
    createdAt: now,
    updatedAt: now,
    anchorAt: now,
    nextRunAt: parsed.data.enabled ? firstDue : null,
  });
  await refreshScheduler();
  return Response.json({ schedule: toView(record) }, { status: 201 });
}
