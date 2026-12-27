import { once, projectOf } from '@/lib/remote/actions';
import { commitFilesOf, GitActionSchema, readProjectGit, runGitAction, type GitResult } from '@/lib/remote/projectGit';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { readJsonBody } from '@/lib/security/bodyLimit';
import type { ActResult } from '@/lib/remote/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A commit's body is short; anything bigger is not a git action. */
const BODY_BYTES = 256 * 1024;

/** The project's git as the page shows it, or with ?commit= the files one commit changed. Read only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  const commit = new URL(req.url).searchParams.get('commit');
  try {
    return Response.json(commit !== null ? await commitFilesOf(project.root, commit) : await readProjectGit(project.root));
  } catch (error) {
    if (error instanceof Error && 'status' in error) return Response.json({ error: { message: error.message } }, { status: (error as { status: number }).status });
    console.error('[phone] git was not read', error instanceof Error ? error.message : error);
    return Response.json({ error: { message: 'Git could not be read for this project.' } }, { status: 500 });
  }
}

/** Commit, push, pull, switch, discard and the rest. A change is said once, however often the phone sends it. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ ok: false, code: 'gone', said: 'That project is no longer on this Mac.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = GitActionSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'That git action is not valid. Check the files and the message.' }, { status: 400 });
  const action = parsed.data;
  if (action.do === 'suggest_message') {
    const { status, body } = await runGitAction(project.root, action);
    return Response.json(body, { status });
  }
  let status = 200;
  const result = await once(`${caller.phoneId}:${action.requestId}`, async () => {
    const outcome = await runGitAction(project.root, action);
    status = outcome.status;
    return outcome.body as ActResult & GitResult;
  });
  return Response.json(result, { status: result.ok ? 200 : status });
}
