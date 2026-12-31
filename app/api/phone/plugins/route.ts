import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { pluginsView } from '@/lib/plugins/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The Plugins list on the phone: read only. Connecting, changing and removing stay on the Mac. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(await pluginsView(), { headers: { 'cache-control': 'no-store' } });
}
