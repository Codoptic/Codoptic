import { ListenBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID } from '@/lib/costudio/store';
import { listenTo } from '@/lib/costudio/listen';
import { voiceOnThisMac } from '@/lib/costudio/voice';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Says one line in the film's voice and keeps it as a file of the film. The page plays it from the asset address. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = ListenBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  // A shot's own voice must be one this Mac has: the same names the film is made with.
  if (parsed.data.voice && !(await voiceOnThisMac(parsed.data.voice))) return Response.json({ error: 'That voice is not on this Mac.' }, { status: 422 });
  const result = await listenTo(id, parsed.data.text, undefined, parsed.data.voice);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.why === 'gone' ? 404 : 422 });
  return Response.json({ asset: result.asset, seconds: result.seconds }, { status: 201 });
}
