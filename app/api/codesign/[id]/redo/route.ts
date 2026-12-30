import { NextResponse } from 'next/server';
import { DESIGN_ID, redoStep } from '@/lib/codesign/store';
import type { ChangeResult } from '@/lib/codesign/types';

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return NextResponse.json({ error: 'No such design.' }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { requestId?: unknown } | null;
  if (typeof body?.requestId !== 'string') return NextResponse.json({ error: 'An undo needs a requestId.' }, { status: 400 });
  const result: ChangeResult = await redoStep(id, 'person', body.requestId.slice(0, 80));
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
