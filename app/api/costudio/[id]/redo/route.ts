import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, redoChange } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Puts back the person's last undone change. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const result = await redoChange(id, 'person');
  return Response.json(result, { status: result.ok ? 200 : 422 });
}
