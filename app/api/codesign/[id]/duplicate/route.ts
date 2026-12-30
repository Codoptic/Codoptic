import { duplicateDesign } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** A copy of the design under a new id, with the same boards and pictures. */
export async function POST(_req: Request, { params }: Params) {
  const { id } = await params;
  try {
    return Response.json({ design: await duplicateDesign(id) }, { status: 201 });
  } catch {
    return Response.json({ error: 'There is no such design.' }, { status: 404 });
  }
}
