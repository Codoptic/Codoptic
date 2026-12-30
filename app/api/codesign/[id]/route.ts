import { notFound } from '@/lib/codesign/api';
import { readDesign, trashDesign } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** One design, with its boards, pages, tokens and assets. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const design = await readDesign(id);
  return design ? Response.json({ design }) : notFound();
}

/** Moves a design to the trash. It can be restored from there. */
export async function DELETE(_req: Request, { params }: Params) {
  const { id } = await params;
  return (await trashDesign(id)) ? Response.json({ ok: true }) : notFound();
}
