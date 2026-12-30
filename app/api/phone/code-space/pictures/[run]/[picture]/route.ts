import { readFile } from 'node:fs/promises';
import { resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';
import { findRunPicture } from '@/lib/media/runPictures';
import { sniffImage } from '@/lib/media/sniff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const;

/**
 * A paired phone's picture from a Code Space run. The phone names only the run and the picture; the file is the one the run's
 * own record gives, inside its project, and its bytes must be a picture. Anything else is a plain not-found.
 */
export async function GET(_req: Request, context: { params: Promise<{ run: string; picture: string }> }) {
  const { run, picture } = await context.params;
  const entry = findRunPicture(run, picture);
  const notFound = () => Response.json({ error: { message: 'No such picture.' } }, { status: 404 });
  if (!entry) return notFound();
  const abs = await resolveWorkspacePath(entry.rootPath, entry.rel, { allowMissing: false }).catch(() => null);
  if (!abs) return notFound();
  const bytes = await readFile(abs).catch(() => null);
  const type = bytes ? sniffImage(new Uint8Array(bytes)) : null;
  if (!bytes || !type) return notFound();
  return new Response(new Uint8Array(bytes), {
    headers: { 'content-type': MIME[type], 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
}
