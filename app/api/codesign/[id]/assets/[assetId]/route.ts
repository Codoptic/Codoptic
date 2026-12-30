import { readAsset } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; assetId: string }> };

/**
 * A stored file, with headers that stop it running as anything but a picture, font or video: no scripts, no outside
 * loads, and no sniffing of another type.
 */
export async function GET(_req: Request, { params }: Params) {
  const { id, assetId } = await params;
  const asset = await readAsset(id, assetId);
  if (!asset) return Response.json({ error: 'There is no such file.' }, { status: 404 });
  return new Response(new Uint8Array(asset.bytes), {
    headers: {
      'Content-Type': asset.mime,
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
