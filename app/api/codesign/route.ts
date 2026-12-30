import { NextResponse } from 'next/server';
import { createDesign, listDesigns } from '@/lib/codesign/store';
import { isTemplateKind } from '@/lib/codesign/template';

export async function GET() {
  return NextResponse.json({ designs: await listDesigns() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { title?: unknown; kind?: unknown } | null;
  const kind = body?.kind ?? 'empty';
  if (!isTemplateKind(kind)) return NextResponse.json({ error: 'Pick a kind of design first.' }, { status: 400 });
  const title = typeof body?.title === 'string' ? body.title.slice(0, 200) : undefined;
  const design = await createDesign({ title, kind });
  return NextResponse.json({ design }, { status: 201 });
}
