import { notFound } from '@/lib/costudio/api';
import { ASSET_LIMITS, type AssetKind } from '@/lib/costudio/assets';
import { PROJECT_ID, storeAsset } from '@/lib/costudio/store';
import { readBodyLimited } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KINDS: AssetKind[] = ['picture', 'sound', 'clip'];

/** Uploads one picture, sound or clip as the raw file. Its type is read from its bytes; the name is ignored. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const kind = new URL(req.url).searchParams.get('kind') as AssetKind | null;
  if (!kind || !KINDS.includes(kind)) return Response.json({ error: 'The upload must say what it is: kind=picture, sound or clip.' }, { status: 400 });
  const read = await readBodyLimited(req, ASSET_LIMITS[kind]);
  if (!read.ok) return read.response;
  const saved = await storeAsset(id, kind, new Uint8Array(read.bytes));
  if (!saved.ok) return Response.json({ error: saved.reason }, { status: saved.reason === 'There is no such film.' ? 404 : 422 });
  return Response.json({ asset: { hash: saved.hash, kind: saved.kind, mime: saved.mime, size: saved.size } }, { status: 201 });
}
