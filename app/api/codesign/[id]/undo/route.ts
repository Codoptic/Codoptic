import { randomUUID } from 'node:crypto';
import { WhoBody, badRequest } from '@/lib/codesign/api';
import { undoStep } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Takes back (or plays back) the newest step of `who`: the person's own, or the agent's last change. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = WhoBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const result = await undoStep(id, parsed.data.who, parsed.data.requestId ?? randomUUID());
  if (result.ok) return Response.json(result);
  return Response.json(result, { status: result.why === 'stale' ? 409 : 422 });
}
