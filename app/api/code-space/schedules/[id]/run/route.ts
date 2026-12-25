import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { runScheduleNow } from '@/lib/code-space/runtime/schedules/scheduler';

export const runtime = 'nodejs';

/** Starts a schedule now. The run shows on the Runs page like any other. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const { id } = await params;
  const result = await runScheduleNow(id);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true }, { status: 202 });
}
