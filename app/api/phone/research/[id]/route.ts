import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { reportOpen } from '@/lib/remote/reports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const report = await reportOpen(decodeURIComponent((await params).id));
  return report ? Response.json({ report }) : Response.json({ error: { message: 'That report is not on this Mac.' } }, { status: 404 });
}
