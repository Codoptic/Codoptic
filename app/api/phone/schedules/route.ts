import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { phoneSchedules } from '@/lib/remote/schedules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return phoneCaller(req) ? Response.json({ schedules: await phoneSchedules() }) : notThePhone();
}
