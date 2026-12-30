import { NextResponse } from 'next/server';
import { ticFilesFolder } from '@/lib/tic/tools/work';
import { serveTicFile } from '@/lib/tic/fileServe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Serves one file from Tic's folder. The path is relative to that folder; the helper refuses anything outside it. */
export async function GET(req: Request) {
  const rel = new URL(req.url).searchParams.get('path') ?? '';
  if (rel.length > 500) return new NextResponse('Not found', { status: 404 });
  const served = await serveTicFile(ticFilesFolder(), rel);
  if (!served.body) return new NextResponse('Not found', { status: served.status });
  return new NextResponse(new Uint8Array(served.body), { status: served.status, headers: served.headers });
}
