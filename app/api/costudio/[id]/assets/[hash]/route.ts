import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { notFound } from '@/lib/costudio/api';
import { PROJECT_ID, readAsset } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One file of a film, in pieces when the browser asks for a range (so a clip can be played and scrubbed). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; hash: string }> }) {
  const { id, hash } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const file = await readAsset(id, hash);
  if (!file) return notFound('There is no such file.');
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  const headers: Record<string, string> = { 'content-type': file.mime, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' };
  if (!range || (range[1] === '' && range[2] === '')) {
    return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream, { headers: { ...headers, 'content-length': String(file.size) } });
  }
  const start = range[1] === '' ? Math.max(0, file.size - Number(range[2])) : Number(range[1]);
  const end = range[2] === '' || range[1] === '' ? file.size - 1 : Math.min(Number(range[2]), file.size - 1);
  if (!(start >= 0 && start <= end && start < file.size)) {
    return new Response(null, { status: 416, headers: { 'content-range': `bytes */${file.size}` } });
  }
  return new Response(Readable.toWeb(createReadStream(file.path, { start, end })) as ReadableStream, {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${file.size}`, 'content-length': String(end - start + 1) },
  });
}
