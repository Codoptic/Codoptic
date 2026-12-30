import { NextResponse } from 'next/server';
import { applyChange, DESIGN_ID } from '@/lib/codesign/store';
import type { ChangeRequest, ChangeResult } from '@/lib/codesign/types';

type Params = { params: Promise<{ id: string }> };

const STATUS: Record<string, number> = { gone: 404, locked: 409, invalid: 400, stale: 409 };

/** One change: a list of operations, applied together or not at all. The body is checked for shape only; ops checks the rest. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return NextResponse.json({ error: 'No such design.' }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Partial<ChangeRequest> | null;
  if (!body || !Array.isArray(body.ops) || typeof body.requestId !== 'string' || typeof body.base !== 'number') {
    return NextResponse.json({ error: 'A change needs ops, base and requestId.' }, { status: 400 });
  }
  const request: ChangeRequest = { base: body.base, by: 'person', ops: body.ops, label: typeof body.label === 'string' ? body.label.slice(0, 200) : undefined, merge: typeof body.merge === 'string' ? body.merge.slice(0, 80) : undefined, requestId: body.requestId.slice(0, 80) };
  const result: ChangeResult = await applyChange(id, request);
  if (result.ok) return NextResponse.json(result);
  return NextResponse.json(result, { status: STATUS[result.why] ?? 400 });
}
