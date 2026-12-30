import { notFound } from '@/lib/codesign/api';
import { exportBoardImage } from '@/lib/codesign/export/raster';
import { closeBrowser, openBrowser } from '@/lib/codesign/look/draw';
import { readDesign } from '@/lib/codesign/store';
import { loadAssetUrls } from '../build';
import { guardBrowser } from '../guard';
import { thumbCacheKey } from './cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** The first board as a picture, for the cards on the home list. Cached by design and revision, so an edit draws it again. */
const cache = new Map<string, Buffer>();
const CACHE_LIMIT = 40;

/** A PNG of the first board, drawn with the export's guarded browser. A design with no boards has no picture. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const design = await readDesign(id);
  if (!design) return notFound();
  const board = design.boards[0];
  if (!board) return notFound('This design has no board to show.');
  const key = thumbCacheKey(id, design.revision);
  const hit = cache.get(key);
  const png = hit ?? (await draw(id, design, board.id));
  if (!hit) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, png);
  }
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60', 'Content-Length': String(png.length) },
  });
}

async function draw(id: string, design: Parameters<typeof exportBoardImage>[0], boardId: string): Promise<Buffer> {
  const raw = await openBrowser();
  try {
    const assets = await loadAssetUrls(id, design);
    return await exportBoardImage(design, boardId, { format: 'png', scale: 1, assets, browser: guardBrowser(raw) });
  } finally {
    await closeBrowser(raw);
  }
}
