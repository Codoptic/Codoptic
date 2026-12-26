import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { signOutRemote } from '@/lib/code-space/runtime/mcp/remoteConnect';

export const runtime = 'nodejs';

const Body = z.object({
  projectRoot: z.string().min(1).max(4096),
  server: z.string().min(1).max(64),
});

/**
 * Signs out of a remote MCP server: the tokens are revoked at the server when it publishes a way to, and the stored sign-in is
 * removed here either way. The response says what happened at the server; it never carries a token.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });

  const result = await signOutRemote({ root: guarded.resolved, serverName: body.data.server });
  if (!result.ok) return Response.json({ error: result.message, reason: result.reason }, { status: result.reason === 'unknown_server' ? 404 : 409 });
  return Response.json({ signedOut: true, revocation: result.revocation });
}
