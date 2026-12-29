import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { needsYou } from '@/lib/needsYou/collect';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What waits for the person, as the phone may see it: Tic's private chats are left out. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(await needsYou({ phone: true }));
}
