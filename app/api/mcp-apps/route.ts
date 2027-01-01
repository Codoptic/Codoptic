import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkLocalRequest } from '@/lib/security/requestGuard';
import { readJsonBody } from '@/lib/security/bodyLimit';
import { allowCardNetwork, dropAsks, readView, runCardCall } from '@/lib/mcpApps/server';

export const runtime = 'nodejs';

/**
 * The app view's two reads: the view itself (op view) and one call to a tool the view may use (op call). Both go through the
 * local-request guard. A call that needs the person's word answers needs_confirmation with an ask; the card repeats the call with that ask once the person allows it.
 */
const Hash = z.string().regex(/^[a-f0-9]{64}$/).optional();
const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('view'), key: z.string().min(1).max(64).optional(), uri: z.string().min(1).max(512), htmlHash: Hash, resultId: Hash }),
  /** The person allowed the card's declared addresses (ui:// address and the server's key). Only the person's click sends this. */
  z.object({ op: z.literal('allowNetwork'), key: z.string().min(1).max(64), uri: z.string().min(1).max(512), htmlHash: Hash, hosts: z.array(z.string().min(1).max(300)).min(1).max(8) }),
  /** Questions the person refused, or whose card went away. */
  z.object({ op: z.literal('dropAsks'), key: z.string().min(1).max(64), askIds: z.array(z.string().regex(/^[a-f0-9]{32}$/)).min(1).max(20) }),
  z.object({
    op: z.literal('call'),
    key: z.string().min(1).max(64),
    tool: z.string().min(1).max(64),
    args: z.record(z.string(), z.unknown()).default({}),
    askId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    /** The run the card came from (its kept answer's id): the call asks as that run's access level would. */
    runId: Hash,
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
  if (body.data.op === 'view') return NextResponse.json(await readView(body.data));
  if (body.data.op === 'dropAsks') {
    dropAsks(body.data.key, body.data.askIds);
    return NextResponse.json({ ok: true });
  }
  if (body.data.op === 'allowNetwork') return NextResponse.json(await allowCardNetwork(body.data, body.data.hosts));
  return NextResponse.json(await runCardCall({ key: body.data.key, tool: body.data.tool, args: body.data.args, askId: body.data.askId, runId: body.data.runId, signal: req.signal }));
}
