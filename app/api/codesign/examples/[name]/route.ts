import { exportBoardImage } from '@/lib/codesign/export/raster';
import { closeBrowser, openBrowser } from '@/lib/codesign/look/draw';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { guardBrowser } from '../../[id]/export/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ name: string }> };

/** A picture of a sample design, for the examples on the home page. The samples are made-up content, not a person's designs. */
const cache = new Map<string, Buffer>();

/** The first board of a sample as a PNG, drawn with the export's guarded browser. Only the named samples are drawn. */
export async function GET(_req: Request, { params }: Params) {
  const { name } = await params;
  const sample = SAMPLES.find((s) => s.id === name);
  if (!sample) return Response.json({ error: 'There is no example with that name.' }, { status: 404 });
  const png = cache.get(name) ?? (await draw(name));
  cache.set(name, png);
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600', 'Content-Length': String(png.length) },
  });
}

async function draw(name: string): Promise<Buffer> {
  const { design } = buildSample(SAMPLES.find((s) => s.id === name)!);
  const board = design.boards[0];
  if (!board) throw new Error('The example has no board.');
  const raw = await openBrowser();
  try {
    return await exportBoardImage(design, board.id, { format: 'png', scale: 1, browser: guardBrowser(raw) });
  } finally {
    await closeBrowser(raw);
  }
}
