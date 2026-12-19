import { promises as fs } from 'node:fs';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceImageContentType, isCodeSpaceImagePath, isRealPathInside, resolveCodeSpaceChild } from '@/lib/code-space/runtime/filePaths';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Query = z.object({
  rootPath: z.string().min(1),
  path: z.string().min(1),
});

export async function GET(req: Request) {
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    rootPath: url.searchParams.get('rootPath') ?? undefined,
    path: url.searchParams.get('path') ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid query' }, { status: 400 });
  }

  if (!isCodeSpaceImagePath(parsed.data.path)) {
    return NextResponse.json({ error: 'Only image assets can be served here' }, { status: 400 });
  }

  const resolved = resolveCodeSpaceChild(parsed.data.rootPath, parsed.data.path);
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });

  const contentType = getCodeSpaceImageContentType(resolved.rel);
  if (!contentType) return NextResponse.json({ error: 'Unsupported image type' }, { status: 415 });
  if (!(await isRealPathInside(resolved.root, resolved.child))) {
    return NextResponse.json({ error: 'Path resolves outside the project root (symlink).' }, { status: 400 });
  }

  try {
    const body = await fs.readFile(resolved.child);
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        // An SVG is a document that can carry script: serve it with no script, no network and no framing,
        // so it cannot run in the app's origin if opened directly (audit API-9).
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      },
    });
  } catch (err) {
    return publicErrorResponse(err);
  }
}
