import { promises as fs } from 'node:fs';
import path from 'node:path';
import { notFound } from '@/lib/costudio/api';
import { filmDuckCurve } from '@/lib/costudio/duck';
import { PROJECT_ID, costudioRoot, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The music's duck curve of a film: the export's gains (duck.ts) as raw 32-bit floats, one a millisecond. Empty for a film with no voice. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const project = await readProject(id);
  if (!project) return notFound();
  const file = await filmDuckCurve(project, path.join(costudioRoot(), 'work', id)).catch(() => null);
  const bytes = file ? new Uint8Array(await fs.readFile(file)) : new Uint8Array(0);
  return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}
