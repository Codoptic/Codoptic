import { exportBoardImage } from '@/lib/codesign/export/raster';
import { homeExample } from '@/lib/codesign/homeExamples';
import { examplePicture } from '@/lib/codesign/homeExamplePictures';
import { guardBrowser } from '../../[id]/export/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ name: string }> };

/**
 * A picture of a home page example: its layout, filled with made-up words that match its card. Drawn once per version and kept in
 * the cache folder; a request for a picture that is being drawn waits for that one.
 */
export async function GET(_req: Request, { params }: Params) {
  const { name } = await params;
  if (!homeExample(name)) return Response.json({ error: 'There is no example with that name.' }, { status: 404 });
  try {
    const png = await examplePicture(name, (design, boardId, browser) => exportBoardImage(design, boardId, { format: 'png', scale: 1, browser: guardBrowser(browser) }));
    if (!png) return Response.json({ error: 'There is no example with that name.' }, { status: 404 });
    return new Response(new Uint8Array(png), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600', 'Content-Length': String(png.length) },
    });
  } catch {
    return Response.json({ error: 'The example picture could not be drawn.' }, { status: 500 });
  }
}
