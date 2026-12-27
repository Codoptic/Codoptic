import { NextResponse } from 'next/server';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { reverseDir } from '@/lib/reverse/limits';

export const runtime = 'nodejs';

/** A target id and a study id, as the reverse tools write them. Anything else is refused before a path is made. */
const TARGET = /^t_[0-9a-f]{12}$/;
const STUDY = /^[0-9A-Za-z-]{10,40}$/;

function specFolder(target: string): string {
  return path.join(reverseDir(), 'specs', target);
}

function titleOf(markdown: string): string {
  return /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim().slice(0, 120) ?? 'Reverse engineering spec';
}

/**
 * Lists a target's specs (newest first), or returns one spec's Markdown and diagram source. Reads only the reverse
 * folder; the text is the target's own quoted evidence and is shown as text, never run.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const target = url.searchParams.get('target') ?? '';
  if (!TARGET.test(target)) return NextResponse.json({ error: 'That is not a study of this app.' }, { status: 400 });
  const folder = specFolder(target);
  const study = url.searchParams.get('study');
  if (study === null) {
    if (!existsSync(folder)) return NextResponse.json({ studies: [] });
    const studies = readdirSync(folder)
      .filter((name) => name.endsWith('.md'))
      .sort()
      .reverse()
      .map((name) => ({ target, study: name.slice(0, -3), title: titleOf(readFileSync(path.join(folder, name), 'utf8')) }));
    return NextResponse.json({ studies });
  }
  if (!STUDY.test(study)) return NextResponse.json({ error: 'That is not a study of this app.' }, { status: 400 });
  const spec = path.join(folder, `${study}.md`);
  if (!existsSync(spec)) return NextResponse.json({ error: 'The study is not there any more.' }, { status: 404 });
  const dsl = path.join(folder, `${study}.dsl`);
  return NextResponse.json({ target, study, markdown: readFileSync(spec, 'utf8'), diagram: existsSync(dsl) ? readFileSync(dsl, 'utf8') : null });
}
