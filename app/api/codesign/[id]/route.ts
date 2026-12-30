import { NextResponse } from 'next/server';
import { DESIGN_ID, readDesign } from '@/lib/codesign/store';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return NextResponse.json({ error: 'No such design.' }, { status: 404 });
  const design = await readDesign(id);
  if (!design) return NextResponse.json({ error: 'No such design.' }, { status: 404 });
  return NextResponse.json({ design });
}
