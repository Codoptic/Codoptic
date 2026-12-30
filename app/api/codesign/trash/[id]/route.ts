import { restoreFromTrash } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Brings a design back from the trash. */
export async function POST(_req: Request, { params }: Params) {
  const { id } = await params;
  return (await restoreFromTrash(id)) ? Response.json({ ok: true }) : Response.json({ error: 'There is no such design in the trash.' }, { status: 404 });
}
