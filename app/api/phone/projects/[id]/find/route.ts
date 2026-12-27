import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { findNames, findText } from '@/lib/remote/projectFiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** ?q= finds files by name (the same answer the @ mention picker reads). ?text= finds lines inside files. Secret files are never named or searched. */
export async function GET(req: Request, { params: paramsPromise }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const query = new URL(req.url).searchParams;
  // A bare @ asks with no letters yet: any files are an answer.
  const names = query.get('q')?.trim();
  const text = (query.get('text') ?? '').trim();
  if (names === undefined && !text) return Response.json({ error: { message: 'Type what to look for.' } }, { status: 400 });
  if ((names?.length ?? 0) > 200 || text.length > 200) return Response.json({ error: { message: 'That is too long to look for.' } }, { status: 400 });
  const project = await projectOf((await paramsPromise).id);
  if (!project) return Response.json({ error: { message: 'That project is no longer on this Mac.' } }, { status: 404 });
  try {
    if (text) return Response.json(await findText(project.root, text));
    return Response.json(await findNames(project.root, names ?? ''));
  } catch (error) {
    console.error('[phone] project search failed', error instanceof Error ? error.message : error);
    return Response.json({ error: { message: 'The search could not be run.' } }, { status: 500 });
  }
}
