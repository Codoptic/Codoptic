import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, duplicateProject, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A copy of the film with the same words and files, and no history. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  const film = await duplicateProject(id);
  return Response.json({ film }, { status: 201 });
}
