import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, undoChange } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Takes back the person's last change. The agent's changes are taken back by the agent's own undo. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const result = await undoChange(id, 'person');
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
