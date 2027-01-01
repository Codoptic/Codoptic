/**
 * One board of the design (n = 0) or of a finished version (n = 1 to 6), as an offline page for the compare view. It has no
 * script, and the response header says so too, so a frame cannot run anything from it.
 */
import { designHtml } from '@/lib/codesign/export/html';
import { loadAssetUrls } from '@/app/api/codesign/[id]/export/build';
import { DESIGN_ID, readDesign } from '@/lib/codesign/store';
import { readJob } from '@/lib/codesign/variants/job';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; n: string }> };

export async function GET(req: Request, { params }: Params) {
  const { id, n: raw } = await params;
  if (!DESIGN_ID.test(id)) return new Response('There is no such design.', { status: 404 });
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 6) return new Response('There is no such version.', { status: 404 });
  const boardId = new URL(req.url).searchParams.get('board') ?? '';
  let designId = id;
  if (n > 0) {
    const job = await readJob(id);
    const version = job?.versions.find((v) => v.n === n);
    if (!version || version.status !== 'done' || !version.copyId) return new Response('That version is not finished.', { status: 404 });
    designId = version.copyId;
  }
  const design = await readDesign(designId);
  if (!design) return new Response('There is no such version.', { status: 404 });
  const board = design.boards.find((b) => b.id === boardId) ?? design.boards[0];
  if (!board) return new Response('There is no board to show.', { status: 404 });
  const assets = await loadAssetUrls(designId, design);
  const html = designHtml(design, [board.id], { assets, title: board.name });
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "sandbox; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
