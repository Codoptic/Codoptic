import { promises as fs } from 'node:fs';
import path from 'node:path';
import { notFound } from '@/lib/costudio/api';
import { filmDuckCurve } from '@/lib/costudio/duck';
import { PROJECT_ID, costudioRoot, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The music's duck curve of a film: the export's gains (duck.ts) as raw 32-bit floats, one a millisecond. Empty for a film with no
 * voice. When it cannot be made the answer is 503, so the player keeps its own fixed duck and does not play the music at full level.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const project = await readProject(id);
  if (!project) return notFound();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const file = await filmDuckCurve(project, path.join(costudioRoot(), 'work', id));
    bytes = file ? new Uint8Array(await fs.readFile(file)) : new Uint8Array(0);
  } catch {
    return Response.json({ error: "The music's level under the voice could not be worked out." }, { status: 503 });
  }
  return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}
