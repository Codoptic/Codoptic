import { z } from 'zod';
import { once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { checkServersFromPhone, decideSkillFromPhone, setPluginFromPhone, setServerFromPhone, toolsView } from '@/lib/remote/settingsTools';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestId = z.string().min(8).max(64);
const project = z.string().min(1).max(200).nullable();
const name = z.string().min(1).max(64);
const Body = z.discriminatedUnion('do', [
  z.strictObject({ requestId, do: z.literal('server'), project, name, on: z.boolean() }),
  z.strictObject({ requestId, do: z.literal('plugin'), project, name, on: z.boolean() }),
  z.strictObject({ requestId, do: z.literal('skill'), project, name, decision: z.enum(['approve', 'reject']) }),
  z.strictObject({ requestId, do: z.literal('check'), project }),
]);

/** The tool servers, plugins and pending skills of one project on this Mac. `?project=` names it; the latest project is the default. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const url = new URL(req.url);
  const chosen = url.searchParams.get('project');
  if (chosen !== null && (chosen.length < 1 || chosen.length > 200)) return Response.json({ error: { message: 'Choose a project.' } }, { status: 400 });
  return Response.json(await toolsView(chosen));
}

/** Turns a server or plugin off (or a user's server on, once approved), declines a pending skill, or checks each server now. Approving is done on the Mac. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Check the choice and try again.' }, { status: 400 });
  const body = parsed.data;
  const result = await once(`${caller.phoneId}:${body.requestId}`, () => {
    switch (body.do) {
      case 'server': return setServerFromPhone(body.project, body.name, body.on);
      case 'plugin': return setPluginFromPhone(body.project, body.name, body.on);
      case 'skill': return decideSkillFromPhone(body.project, body.name, body.decision);
      case 'check': return checkServersFromPhone(body.project);
    }
  });
  return Response.json(result, { status: result.ok ? 200 : result.code === 'at_mac' ? 403 : 409 });
}
