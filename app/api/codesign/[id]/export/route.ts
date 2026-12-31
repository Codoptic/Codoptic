import { boardIdsInOrder } from '@/lib/codesign/order';
import { z } from 'zod';
import { notFound } from '@/lib/codesign/api';
import { closeBrowser, openBrowser } from '@/lib/codesign/look/draw';
import { readDesign } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { EXPORT_FORMATS, isExportFormat } from '@/components/codesign/export/formats';
import { buildExport, loadAssetUrls } from './build';
import { guardBrowser } from './guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ExportBody = z
  .object({
    format: z.string().max(20),
    /** The boards to export, in order. All of them when omitted. */
    boards: z.array(z.string().max(64)).max(50).optional(),
  })
  .strict();

type Params = { params: Promise<{ id: string }> };

/** Plain words for an error, shown as they are. */
const plain = (error: string, status: number) => Response.json({ error }, { status });

/** A header-safe ASCII fallback name, with the full UTF-8 name after it (RFC 5987). */
function disposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Makes one export file (PDF, PNG, PowerPoint or a web page) for all boards or the ones named. The file is the response body;
 * what could not be kept comes back in the X-Export-Notes header as encoded JSON. A cancelled request closes the browser.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const design = await readDesign(id);
  if (!design) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = ExportBody.safeParse(read.value);
  if (!parsed.success) return plain('Choose a format, then try again.', 400);
  const { format, boards } = parsed.data;
  if (!isExportFormat(format)) {
    return plain(`Choose one of these formats: ${EXPORT_FORMATS.map((f) => f.label.split(',')[0]).join(', ')}.`, 400);
  }
  const boardIds = boards && boards.length > 0 ? boards : boardIdsInOrder(design);
  if (boardIds.length === 0) return plain('This design has no boards to export.', 400);
  for (const boardId of boardIds) {
    if (!design.boards.some((b) => b.id === boardId)) return plain(`There is no board "${boardId}" in this design.`, 400);
  }

  const raw = await openBrowser();
  const stop = () => void closeBrowser(raw).catch(() => undefined);
  req.signal.addEventListener('abort', stop, { once: true });
  try {
    const assets = await loadAssetUrls(id, design);
    if (req.signal.aborted) return plain('The export was cancelled.', 499);
    const built = await buildExport({ design, format, boardIds, assets, browser: guardBrowser(raw) });
    if (req.signal.aborted) return plain('The export was cancelled.', 499);
    return new Response(new Uint8Array(built.bytes), {
      status: 200,
      headers: {
        'Content-Type': built.mime,
        'Content-Disposition': disposition(built.filename),
        'Content-Length': String(built.bytes.length),
        'Cache-Control': 'no-store',
        'X-Export-Notes': encodeURIComponent(JSON.stringify(built.notes)),
      },
    });
  } catch (error) {
    if (req.signal.aborted) return plain('The export was cancelled.', 499);
    console.error('[codesign] export failed', error);
    return plain('The export could not be made. Check the design for a broken picture or a very large board, then try again.', 500);
  } finally {
    req.signal.removeEventListener('abort', stop);
    await closeBrowser(raw).catch(() => undefined);
  }
}
