import { agentsView } from '@/lib/agents/outside/overview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The other coding agents on this Mac: installed, signed in, their models and what is left of their plans. `?again=1` asks the programs now. */
export async function GET(req: Request) {
  return Response.json({ agents: await agentsView(new URL(req.url).searchParams.get('again') === '1') });
}
