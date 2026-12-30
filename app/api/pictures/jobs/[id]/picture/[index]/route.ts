import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { picturesDeps } from '@/lib/media/deps';
import { sniffImage } from '@/lib/media/sniff';

const MIME_OF = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID = /^[A-Za-z0-9_-]{6,80}$/;

/**
 * One picture a job made, for the chat's Change it and Use it. Only the job's own output is read, by its number; no path comes from
 * the request, and the phone gateway does not open this route.
 */
export async function GET(_req: Request, context: { params: Promise<{ id: string; index: string }> }) {
  const { id, index } = await context.params;
  const number = Number(index);
  const deps = await picturesDeps();
  const job = ID.test(id) && Number.isInteger(number) ? await deps.store.load(id) : null;
  const output = job?.outputs[number - 1];
  if (!job || !output) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  const bytes = new Uint8Array(await readFile(path.resolve(output.file)).catch(() => new Uint8Array()));
  const type = sniffImage(bytes);
  if (!type) return Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  return new Response(bytes, { headers: { 'content-type': MIME_OF[type], 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
