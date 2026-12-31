import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, costudioRoot, readProject } from '@/lib/costudio/store';
import { cachedSpoken } from '@/lib/costudio/spoken';
import path from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The real spoken length of each line that has been spoken. A line not yet spoken has no entry; the screen keeps its estimate. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const film = await readProject(id);
  if (!film) return notFound();
  const spoken = await cachedSpoken(film, { cacheDir: path.join(costudioRoot(), 'work', id) });
  return Response.json({ spoken });
}
