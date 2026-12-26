import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { home } from '@/lib/remote/inbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return phoneCaller(req) ? Response.json(await home()) : notThePhone();
}
