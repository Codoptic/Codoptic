import { agentsView } from '@/lib/agents/outside/overview';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** As the Mac's own list. Signing in stays on the Mac, inside each program. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json({ agents: await agentsView(new URL(req.url).searchParams.get('again') === '1') });
}
