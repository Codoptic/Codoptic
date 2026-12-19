import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { startRemoteConnect } from '@/lib/code-space/runtime/mcp/remoteConnect';

export const runtime = 'nodejs';

const Body = z.object({
  projectRoot: z.string().min(1).max(4096),
  server: z.string().min(1).max(64),
});

/**
 * Starts the browser authorisation for an approved remote MCP server. The response carries the address to open; the
 * server itself never opens a browser (MCP audit F14, F24).
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });

  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });

  const result = await startRemoteConnect({ root: guarded.resolved, serverName: body.data.server });
  if (!result.ok) {
    const status = result.reason === 'failed' ? 502 : result.reason === 'unknown_server' ? 404 : 409;
    return Response.json({ error: result.message, reason: result.reason }, { status });
  }
  return Response.json({ authorizationUrl: result.authorizationUrl, alreadyAuthorized: result.alreadyAuthorized });
}
