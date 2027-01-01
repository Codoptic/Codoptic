import { z } from 'zod';
import { PROJECT_ID } from '@/lib/costudio/store';
import { saveShotToLibrary, placeFromLibrary } from '@/lib/costudio/library';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const SaveFromShot = z.object({ action: z.literal('save'), shot: z.string().min(1).max(64), kind: z.enum(['person', 'place', 'look']), name: z.string().min(1).max(60) }).strict();
const UseFromLibrary = z
  .object({ action: z.literal('use'), entry: z.string().min(1).max(64), shot: z.string().min(1).max(64).optional(), rev: z.number().int().min(0), requestId: z.string().min(1).max(100) })
  .strict();
const Body = z.union([SaveFromShot, UseFromLibrary]);

/**
 * A film's library actions: save a shot's person, place or look to the library, or use a library entry in a film (and in a shot,
 * when one is named). The same refusal applies at save and at use. Use is one change, so one Undo takes it back.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return Response.json({ error: 'There is no such film.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'The request is not in the right form.' }, { status: 400 });
  const body = parsed.data;
  if (body.action === 'save') {
    const result = await saveShotToLibrary(id, { shot: body.shot, kind: body.kind, name: body.name });
    if (!result.ok) return Response.json(result, { status: result.error.startsWith('The library holds') ? 409 : result.error.startsWith('There is no such') ? 404 : 422 });
    return Response.json(result, { status: 201 });
  }
  const result = await placeFromLibrary(id, body.entry, { rev: body.rev, requestId: body.requestId, by: 'person', shot: body.shot });
  if (!result.ok) return Response.json(result, { status: result.error.startsWith('There is no such') ? 404 : 422 });
  const { outcome } = result;
  if (outcome.ok) return Response.json(outcome);
  const status = outcome.why === 'stale' ? 409 : outcome.why === 'gone' ? 404 : outcome.why === 'busy' ? 503 : 422;
  return Response.json(outcome, { status });
}
