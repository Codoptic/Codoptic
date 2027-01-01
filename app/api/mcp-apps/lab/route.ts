import { appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { cardServerKey, keepCardRun, registerCardServer } from '@/lib/mcpApps/server';
import { checkLocalRequest } from '@/lib/security/requestGuard';
import { readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/**
 * Dev lab for app cards: starts the two lab servers (a chart and a form server, and a hostile one) and runs their tools, so the
 * card path can be tried in a browser. Off unless CODOPTIC_MCP_APPS_LAB=1, and always 404 in a production build.
 */
const LAB_SERVERS: Record<string, string> = { 'lab-chart': 'chartServer.mjs', 'lab-hostile': 'hostileServer.mjs' };
const started = new Map<string, McpSession>();
const keys = new Map<string, string>();

const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('start') }),
  z.object({ op: z.literal('run'), server: z.string().min(1).max(64), tool: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).default({}) }),
]);

export async function POST(req: Request): Promise<Response> {
  if (process.env.CODOPTIC_MCP_APPS_LAB !== '1' || process.env.NODE_ENV === 'production') return new NextResponse(null, { status: 404 });
  const guard = checkLocalRequest({ method: req.method, host: req.headers.get('host'), origin: req.headers.get('origin'), secFetchSite: req.headers.get('sec-fetch-site'), allowedHosts: process.env.CODOPTIC_ALLOWED_HOSTS });
  if (!guard.ok) return NextResponse.json({ error: guard.reason }, { status: guard.status ?? 403 });
  const read = await readJsonBody(req, 16 * 1024);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const stateDir = process.env.CODOPTIC_STATE_DIR || os.tmpdir();
  const logFile = path.join(stateDir, 'mcp-apps-lab.log');
  if (body.data.op === 'start') {
    for (const [name, script] of Object.entries(LAB_SERVERS)) {
      if (started.has(name)) continue;
      const session = new McpSession({ transport: 'stdio', name, scope: 'user', command: process.execPath, args: [path.join(process.cwd(), 'scripts/mcp-apps-lab', script), logFile], env: {}, timeoutMs: 5000 }, { cwd: process.cwd() });
      await session.start();
      await session.listTools();
      started.set(name, session);
      // The child's pid is written to the state folder, so the person or a test can stop exactly these programs.
      if (session.pid !== undefined) appendFileSync(path.join(stateDir, 'mcp-apps-lab.pids'), `${session.pid}\n`);
      const key = cardServerKey({ root: process.cwd(), scope: 'user', name, fingerprint: script });
      keys.set(name, key);
      registerCardServer(key, name, session);
    }
    return NextResponse.json({ ok: true, servers: [...started.keys()] });
  }
  const session = started.get(body.data.server);
  if (!session) return NextResponse.json({ error: 'The lab is not started.' }, { status: 409 });
  const outcome = await session.callTool(body.data.tool, body.data.args);
  const key = keys.get(body.data.server) ?? '';
  const kept = outcome.card ? await keepCardRun(session, key, outcome.card, outcome.result) : undefined;
  return NextResponse.json({ text: outcome.text, isError: outcome.isError, card: kept?.uri, keep: kept ? { key, htmlHash: kept.htmlHash, resultId: kept.resultId } : undefined });
}
