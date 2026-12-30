import { ChangeBody, badRequest } from '@/lib/codesign/api';
import { applyChange } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import type { ChangeRequest, DesignOp } from '@/lib/codesign/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Applies one change, all or nothing. A stale base is refused with the present design, so the sender can redo its change. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = ChangeBody.safeParse(read.value);
  if (!parsed.success) return badRequest(parsed.error);
  const request = { ...parsed.data, ops: parsed.data.ops as unknown as DesignOp[] } as ChangeRequest;
  const result = await applyChange(id, request);
  if (result.ok) return Response.json(result);
  const status = result.why === 'stale' ? 409 : result.why === 'gone' ? 404 : 422;
  return Response.json(result, { status });
}
