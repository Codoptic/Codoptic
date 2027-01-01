import { ListenBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID } from '@/lib/costudio/store';
import { listenTo } from '@/lib/costudio/listen';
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
  // A voice this Mac does not have is spoken in the default voice, as the finished film does (listen.ts).
  const result = await listenTo(id, parsed.data.text, undefined, parsed.data.voice);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.why === 'gone' ? 404 : 422 });
  return Response.json({ asset: result.asset, seconds: result.seconds }, { status: 201 });
}
