import { drawDiagram, phoneDiagrams } from '@/lib/remote/diagrams';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The list, or with ?id= one drawn diagram. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const query = new URL(req.url).searchParams;
  const id = query.get('id');
  if (!id) return Response.json({ diagrams: await phoneDiagrams() });
  try {
    return Response.json(await drawDiagram(id, Math.trunc(Number(query.get('page')) || 0)));
  } catch (error) {
    console.error('[phone] a diagram was not drawn', error instanceof Error ? error.message : error);
    return Response.json({ problem: 'This diagram could not be drawn. Open it on your Mac.' });
  }
}
