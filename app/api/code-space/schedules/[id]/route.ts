import { deleteSchedule, updateSchedule } from '@/lib/code-space/runtime/schedules/save';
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
  const saved = await updateSchedule(id, read.value);
  return saved.ok ? Response.json({ schedule: saved.value }) : Response.json({ error: saved.error }, { status: saved.status });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const removed = await deleteSchedule(id);
  return removed.ok ? Response.json({ ok: true }) : Response.json({ error: removed.error }, { status: removed.status });
}
