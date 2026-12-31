import { PluginActionSchema } from '@/lib/plugins/actionSchema';
import { act, pluginsView } from '@/lib/plugins/service';
import type { PluginAction } from '@/lib/plugins/types';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The Plugins page's view: the last known state, read from files. Nothing is started and nothing is waited for on the network. */
export async function GET() {
  return Response.json(await pluginsView(), { headers: { 'cache-control': 'no-store' } });
}

/**
 * One action on the Plugins page: connect, add, check, turn, agent, defaults, permission, reconnect, disconnect or remove. Writes
 * need the approval cookie and the same origin (approvalAuthority.ts). The answer never carries a key.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = PluginActionSchema.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ ok: false, says: 'Check the choice and try again.' }, { status: 400 });
  const answer = await act(parsed.data as PluginAction);
  return Response.json(answer, { status: answer.ok ? 200 : 409, headers: { 'cache-control': 'no-store' } });
}
