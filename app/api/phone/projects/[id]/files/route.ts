import { once, projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { changeFile, FileChange, listFolder, readProjectFile, type Outcome } from '@/lib/remote/projectFiles';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const gone = () => Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
const failed = (message: string, status: number) => Response.json({ error: { message } }, { status });

/** ?path= lists one folder of the project. ?path=&read=1 gives one file's text, or a picture's bytes. */
export async function GET(req: Request, { params: paramsPromise }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf((await paramsPromise).id);
  if (!project) return gone();
  const query = new URL(req.url).searchParams;
  const at = query.get('path') ?? '';
  if (at.length > 1_000) return failed('That path is too long.', 400);
  try {
    if (query.get('read') === '1') {
      const file = await readProjectFile(project.root, at);
      if (!file.ok) return failed(file.said, file.status);
      const { ok: _ok, ...body } = file;
      return Response.json(body);
    }
    const listed = await listFolder(project.root, at);
    if (!listed.ok) return failed(listed.said, listed.status);
    const { ok: _ok, ...body } = listed;
    return Response.json(body);
  } catch (error) {
    console.error('[phone] project files were not read', error instanceof Error ? error.message : error);
    return failed('The files could not be read.', 500);
  }
}

/** Changes a file or folder of the project. A change that worked says `undoId`, which `undo` takes back. */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ id: string }> }) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = FileChange.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'Those changes are not valid.' }, { status: 400 });
  const project = await projectOf((await paramsPromise).id);
  if (!project) return Response.json({ ok: false, code: 'gone', said: 'That project is no longer on this Mac.' }, { status: 404 });
  try {
    const result = (await once(`${caller.phoneId}:${parsed.data.requestId}`, () => changeFile(project.root, parsed.data))) as Outcome;
    if (result.ok) return Response.json(result, { status: 200 });
    const { status, ...body } = result;
    return Response.json(body, { status });
  } catch (error) {
    console.error('[phone] a project file change failed', error instanceof Error ? error.message : error);
    return Response.json({ ok: false, code: 'failed', said: 'That did not finish on your Mac. Check the file before you try again.' }, { status: 500 });
  }
}
