import { ASSET_LIMITS, cleanSvg, limitFor, parsePictureInsert, sniffAsset } from '@/lib/codesign/assets';
import { UPLOAD_LIMIT } from '@/lib/codesign/api';
import { storeAsset } from '@/lib/codesign/store';
import { readBodyLimited } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Stores a picture, font or video the person dropped. The kind comes from the bytes. An SVG is cleaned first. The file is
 * added to the design as a change, so it shows in History.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readBodyLimited(req, UPLOAD_LIMIT);
  if (!read.ok) return read.response;
  const sniffed = sniffAsset(read.bytes);
  if (!sniffed) return Response.json({ error: 'That file is not a picture, font or video this design can use.' }, { status: 415 });
  if (read.bytes.length > limitFor(sniffed.kind)) {
    const mb = Math.round(limitFor(sniffed.kind) / 1024 / 1024);
    return Response.json({ error: `That ${sniffed.kind} is larger than ${mb} MB.` }, { status: 413 });
  }
  let bytes = read.bytes;
  if (sniffed.kind === 'svg') {
    try {
      bytes = Buffer.from(cleanSvg(read.bytes.toString('utf8')).svg, 'utf8');
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'This SVG could not be cleaned.' }, { status: 422 });
    }
  }
  const name = (req.headers.get('x-file-name') ?? 'upload').replace(/[^\w .-]/g, '_').slice(0, 120) || 'upload';
  // A picture can be sent with the place it goes on its board: both are then one change, which one Undo takes back.
  const assetId = req.headers.get('x-asset-id') ?? undefined;
  if (assetId !== undefined && !/^[a-f0-9]{12}$/.test(assetId)) return Response.json({ error: 'The picture id is not valid.' }, { status: 400 });
  let ops;
  try {
    const raw = req.headers.get('x-insert');
    ops = parsePictureInsert(raw === null ? undefined : decodeURIComponent(raw), assetId ?? '');
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'The place for this picture is not valid.' }, { status: 400 });
  }
  const stored = await storeAsset(id, { bytes, ext: sniffed.ext, mime: sniffed.mime, name, w: sniffed.w, h: sniffed.h }, { assetId, ops });
  if (!stored) return Response.json({ error: 'The file could not be added to this design.' }, { status: 404 });
  return Response.json({ assetId: stored.assetId, asset: stored.asset, limits: ASSET_LIMITS }, { status: 201 });
}
