import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { approvePlugin, revokePlugin } from '@/lib/code-space/runtime/mcp/plugins';

export const runtime = 'nodejs';

/**
 * Approves or revokes a plugin. Approval is for the digest the person was shown: the folder is read again here and a change since
 * then is refused. The route takes a plugin's name, never a path, so it cannot approve a folder the list did not show.
 */
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), projectRoot: z.string().min(1).max(4096), plugin: z.string().min(1).max(64), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({ action: z.literal('revoke'), projectRoot: z.string().min(1).max(4096), plugin: z.string().min(1).max(64) }),
]);

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  const result = body.data.action === 'approve'
    ? await approvePlugin(guarded.resolved, body.data.plugin, body.data.digest)
    : await revokePlugin(guarded.resolved, body.data.plugin);
  if (!result.ok) return Response.json({ error: result.reason, code: result.code }, { status: result.code === 'plugin_missing' ? 404 : 409 });
  return Response.json({ ok: true });
}
