import { promises as fs } from 'node:fs';
import { libraryPictureFor } from '@/lib/costudio/library';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A library entry's picture, by its hash. Only a picture an entry holds is sent. */
export async function GET(_req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  const found = await libraryPictureFor(hash);
  if (!found) return Response.json({ error: 'There is no such picture in the library.' }, { status: 404 });
  const bytes = await fs.readFile(found.path);
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': found.mime, 'cache-control': 'private, max-age=3600' } });
}
