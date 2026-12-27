import { once, projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { listPhoneTerminals, openPhoneTerminal, TerminalOpen } from '@/lib/remote/terminal';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The terminals this phone has open in one project. Only ones this phone opened are listed. */
export async function GET(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const id = new URL(req.url).searchParams.get('project') ?? '';
  const project = id ? await projectOf(id) : null;
  if (!project) return Response.json({ error: { message: 'That project is not on this Mac.' } }, { status: 404 });
  return Response.json({ terminals: listPhoneTerminals(caller.phoneId, project.root) });
}

/** Opens a shell in the project's folder. At most six are open from a phone at once. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = TerminalOpen.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a project for the terminal.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, async () => {
    const project = await projectOf(parsed.data.project);
    if (!project) return { ok: false as const, code: 'gone', said: 'That project is not on this Mac.' };
    return openPhoneTerminal(caller.phoneId, project.root, project.name, parsed.data.cols, parsed.data.rows);
  });
  return Response.json(result, { status: result.ok ? 200 : result.code === 'gone' ? 404 : 409 });
}
