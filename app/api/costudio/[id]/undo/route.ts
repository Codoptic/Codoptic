import { StepBody, badRequest, notFound } from '@/lib/costudio/api';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { PROJECT_ID, undoChange } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Takes back the person's last change. The agent's changes are taken back by the agent's own undo. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = StepBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const result = await undoChange(id, 'person', parsed.data.requestId);
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
