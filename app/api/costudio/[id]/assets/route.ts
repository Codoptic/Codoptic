import { notFound } from '@/lib/costudio/api';
import { ASSET_LIMITS, type AssetKind } from '@/lib/costudio/assets';
import { PROJECT_ID } from '@/lib/costudio/store';
import { keepUpload } from '@/lib/costudio/upload';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KINDS: AssetKind[] = ['picture', 'sound', 'clip'];

/** Uploads one picture, sound or clip as the raw file, streamed to disk. Its type is read from its bytes; the name is ignored. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const kind = new URL(req.url).searchParams.get('kind') as AssetKind | null;
  if (!kind || !KINDS.includes(kind)) return Response.json({ error: 'The upload must say what it is: kind=picture, sound or clip.' }, { status: 400 });
  // Streamed to a temporary file as it arrives, so a large clip is never held whole in memory; the size limit is checked as it arrives.
  const kept = await keepUpload(id, kind, req.body, ASSET_LIMITS[kind]);
  if (!kept.ok) return Response.json({ error: kept.reason }, { status: kept.status });
  return Response.json({ asset: { hash: kept.hash, kind: kept.kind, mime: kept.mime, size: kept.size } }, { status: 201 });
}
