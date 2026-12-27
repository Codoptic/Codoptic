import { z } from 'zod';
import { addOwnAgent, removeOwnAgent } from '@/lib/agents/outside/ownAgents';
import { agentsAfter, agentsView } from '@/lib/agents/outside/overview';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NewAgent = z.strictObject({ name: z.string().trim().min(1).max(60), command: z.string().trim().min(1).max(1_000) });

/** The other coding agents on this Mac: installed, signed in, their models and what is left of their plans. `?again=1` asks the programs now. */
export async function GET(req: Request) {
  return Response.json({ agents: await agentsView(new URL(req.url).searchParams.get('again') === '1') });
}

/** Adds an agent by the command that starts it. On the Mac only: the phone has no way to it, because the command is run here. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = NewAgent.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Enter a name and the command that starts it.' }, { status: 400 });
  const added = await addOwnAgent(parsed.data.name, parsed.data.command);
  if (!added.ok) return Response.json({ error: added.message }, { status: 409 });
  return Response.json({ agents: await agentsAfter({ added: added.agent.id }) });
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!(await removeOwnAgent(id))) return Response.json({ error: 'That agent is not on the list any more.' }, { status: 404 });
  return Response.json({ agents: await agentsAfter({ removed: id }) });
}
