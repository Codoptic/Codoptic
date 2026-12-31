import { setBed } from '@/lib/costudio/bed';
import { MusicBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID } from '@/lib/costudio/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Composes the film's music bed (a mood, or another version), or turns the music off. An uploaded file is never replaced by this. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = MusicBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const { mood, seed, off, requestId } = parsed.data;
  const outcome = await setBed(id, off ? { off: true } : { mood, seed }, requestId);
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.why === 'gone' ? 404 : 422 });
  return Response.json({ project: outcome.project });
}
