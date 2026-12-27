import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { MCP_SERVER_NAME_PATTERN } from '@/lib/code-space/runtime/mcpApproval';
import { guardPath } from '@/lib/security/pathGuard';
import { approveShownMcpServer } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { McpError } from '@/lib/code-space/runtime/mcp/errors';
import { addUserServer, removeUserServer, setUserServerDisabled, USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { defaultTokenStore } from '@/lib/code-space/runtime/mcp/oauth';

export const runtime = 'nodejs';

/**
 * Adds, turns off or turns on, and removes servers in the person's own list (~/.codoptic/mcp.json). A new server runs only after
 * its approval card is answered, as any server does. A typed bearer token for a remote server is stored as a secret; the list keeps
 * only a reference to it. Other header and environment values are not accepted here: a remote server signs in through OAuth.
 */
const Name = z.string().regex(MCP_SERVER_NAME_PATTERN).max(32);
const Add = z.object({
  action: z.literal('add'),
  name: Name,
  url: z.string().min(8).max(2048).optional(),
  token: z.string().min(1).max(4096).regex(/^[^\r\n\0]+$/).optional(),
  command: z.string().min(1).max(512).optional(),
  args: z.array(z.string().max(4096)).max(64).optional(),
});
const Toggle = z.object({ action: z.literal('toggle'), name: Name, disabled: z.boolean() });
const Remove = z.object({ action: z.literal('remove'), name: Name });
/** Approves one server of a project for exactly the configuration the screen showed. */
const Approve = z.object({ action: z.literal('approve'), name: Name, projectRoot: z.string().min(1).max(4096), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const Body = z.discriminatedUnion('action', [Add, Toggle, Remove, Approve]);

const STATUS: Record<string, number> = { mcp_server_exists: 409, mcp_server_missing: 404 };

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const file = USER_MCP_FILE();
  try {
    const data = body.data;
    if (data.action === 'add') {
      if (Boolean(data.url) === Boolean(data.command)) return NextResponse.json({ error: 'Give either an address or a command, not both.' }, { status: 400 });
      await addUserServer(file, { name: data.name, url: data.url, token: data.token, command: data.command, args: data.args }, defaultTokenStore());
    } else if (data.action === 'toggle') {
      await setUserServerDisabled(file, data.name, data.disabled);
    } else if (data.action === 'approve') {
      const guarded = guardPath(data.projectRoot);
      if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
      const answer = await approveShownMcpServer(guarded.resolved, data.name, data.fingerprint);
      if (!answer.ok) return NextResponse.json({ error: answer.reason === 'changed' ? 'Its configuration changed since it was shown. Read it again, then approve it.' : 'That server is no longer in the configuration.' }, { status: 409 });
    } else {
      await removeUserServer(file, data.name);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof McpError) return NextResponse.json({ error: error.message, code: error.code }, { status: STATUS[error.code] ?? 400 });
    return NextResponse.json({ error: 'The server list could not be changed.' }, { status: 500 });
  }
}
