import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, historyOf } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whether this person can undo, and whether they can redo. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  return Response.json(await historyOf(id, 'person'));
}
