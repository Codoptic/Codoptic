import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { createSchedule, parseScheduleInput } from '@/lib/code-space/runtime/schedules/save';
import { listAllSchedules, toView, type ScheduleInput } from '@/lib/code-space/runtime/schedules/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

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
  const parsed = parseScheduleInput(read.value);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const made = await createSchedule(parsed.value as ScheduleInput);
  if (!made.ok) return Response.json({ error: made.error }, { status: made.status });
  return Response.json({ schedule: made.value }, { status: 201 });
}
