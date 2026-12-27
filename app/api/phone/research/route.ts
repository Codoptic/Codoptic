import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { reportList } from '@/lib/remote/reports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return phoneCaller(req) ? Response.json({ reports: await reportList() }) : notThePhone();
}
