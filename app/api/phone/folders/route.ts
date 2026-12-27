import { once, openProject } from '@/lib/remote/actions';
import { FolderAction, FolderProblem, findFolders, listFolders } from '@/lib/remote/folders';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** ?path= lists the folders inside one, named from home; ?find= looks for a folder by name. Names only. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  const query = new URL(req.url).searchParams;
  const find = (query.get('find') ?? '').trim();
  const at = query.get('path') ?? '';
  if (find.length > 100 || at.length > 1_000) return Response.json({ error: { message: 'That is too long.' } }, { status: 400 });
  try {
    return Response.json(find ? await findFolders(find) : await listFolders(at));
  } catch (error) {
    if (error instanceof FolderProblem) return Response.json({ error: { message: error.message } }, { status: 409 });
    console.error('[phone] folders were not read', error instanceof Error ? error.message : error);
    return Response.json({ error: { message: 'The folders could not be read.' } }, { status: 500 });
  }
}

/** Makes a folder one of the phone's projects, or makes a new one. */
export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = FolderAction.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Choose a folder, or give the new one a name.' }, { status: 400 });
  const result = await once(`${caller.phoneId}:${parsed.data.requestId}`, () => openProject(parsed.data));
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
