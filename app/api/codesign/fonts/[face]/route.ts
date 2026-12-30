import { faceById } from '@/lib/codesign/fonts';
import { readBundledFace } from '@/lib/codesign/fonts-read';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ face: string }> };

/**
 * One bundled font (Inter, Source Serif 4 or JetBrains Mono, by face id from lib/codesign/fonts.ts), read from the project's own
 * files. Anything else is a 404: the request names a face in the list, never a path.
 */
export async function GET(_req: Request, { params }: Params) {
  const { face } = await params;
  const known = faceById(face);
  const bytes = known ? await readBundledFace(known) : undefined;
  if (!bytes) return Response.json({ error: 'There is no such font.' }, { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'font/woff2',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
    },
  });
}
