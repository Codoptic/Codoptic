import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkLocalRequest } from '@/lib/security/requestGuard';
import { readJsonBody } from '@/lib/security/bodyLimit';
import { readView, runCardCall } from '@/lib/mcpApps/server';

export const runtime = 'nodejs';

/**
 * The app view's two reads: the view itself (op view) and one call to a tool the view may use (op call). Both go through the
 * local-request guard. A call that needs the person's word answers needs_confirmation, and the card asks them outside its frame.
 */
const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('view'), server: z.string().min(1).max(64), uri: z.string().min(1).max(512) }),
  z.object({
    op: z.literal('call'),
    server: z.string().min(1).max(64),
    tool: z.string().min(1).max(64),
    args: z.record(z.string(), z.unknown()).default({}),
    confirmed: z.boolean().default(false),
  }),
]);

export async function POST(req: Request): Promise<Response> {
  const guard = checkLocalRequest({
    method: req.method,
    host: req.headers.get('host'),
    origin: req.headers.get('origin'),
    secFetchSite: req.headers.get('sec-fetch-site'),
    allowedHosts: process.env.CODOPTIC_ALLOWED_HOSTS,
  });
  if (!guard.ok) return NextResponse.json({ error: guard.reason }, { status: guard.status ?? 403 });
  const read = await readJsonBody(req, 32 * 1024);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  if (body.data.op === 'view') return NextResponse.json(await readView(body.data.server, body.data.uri));
  return NextResponse.json(await runCardCall({ server: body.data.server, tool: body.data.tool, args: body.data.args, confirmed: body.data.confirmed, signal: req.signal }));
}
