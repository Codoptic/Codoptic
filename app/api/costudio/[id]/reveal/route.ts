import { RevealBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID } from '@/lib/costudio/store';
import { revealFilm } from '@/lib/costudio/reveal';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Shows one of the film's files in Finder. Only the Mac itself, and only a file of this film, found by its hash. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = RevealBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const result = await revealFilm(id, parsed.data.hash);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true });
}
