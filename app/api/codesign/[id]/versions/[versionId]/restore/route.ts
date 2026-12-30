import { randomUUID } from 'node:crypto';
import { restoreVersion } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; versionId: string }> };

/** Restores a named version as a new change, which can itself be taken back. */
export async function POST(_req: Request, { params }: Params) {
  const { id, versionId } = await params;
  const result = await restoreVersion(id, versionId, randomUUID());
  if (result.ok) return Response.json(result);
  return Response.json(result, { status: result.why === 'stale' ? 409 : 422 });
}
