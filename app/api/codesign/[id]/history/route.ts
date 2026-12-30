import { readHistory } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** History as steps, after a revision if `since` is given. */
export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const since = Math.max(0, Number(new URL(req.url).searchParams.get('since') ?? 0) || 0);
  return Response.json({ entries: await readHistory(id, since) });
}
