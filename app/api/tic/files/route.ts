import path from 'node:path';
import { NextResponse } from 'next/server';
import { ticFilesFolder } from '@/lib/tic/tools/work';
import { serveTicFile } from '@/lib/tic/fileServe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Serves one file from Tic's folder. The path is relative to that folder; the helper refuses anything outside it.
 * With check=1 it answers 200 with no bytes when the file is there, so a card can say when it is gone.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const raw = url.searchParams.get('path') ?? '';
  if (raw.length > 500) return new NextResponse('Not found', { status: 404 });
  const folder = ticFilesFolder();
  // A path the tools returned may be absolute: it is served only when it is inside the folder, as a path relative to it.
  const rel = path.isAbsolute(raw) ? path.relative(folder, raw) : raw;
  const served = await serveTicFile(folder, rel);
  if (!served.body) return new NextResponse('Not found', { status: served.status });
  if (url.searchParams.get('check') === '1') return new NextResponse(null, { status: 200, headers: served.headers });
  return new NextResponse(new Uint8Array(served.body), { status: served.status, headers: served.headers });
}
