import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, restoreFromTrash } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Brings a film back from the trash. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  try {
    await restoreFromTrash(id);
  } catch {
    return notFound('There is no such film in the trash.');
  }
  return Response.json({ ok: true });
}
