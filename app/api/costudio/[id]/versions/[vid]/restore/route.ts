import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, restoreVersion } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Puts the film back to a named version. The film as it was just before is kept as "Before restore". */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string; vid: string }> }) {
  const { id, vid } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const result = await restoreVersion(id, vid);
  return Response.json(result, { status: result.ok ? 200 : result.why === 'gone' ? 404 : 422 });
}
