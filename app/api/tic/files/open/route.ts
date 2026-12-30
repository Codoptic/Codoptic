import path from 'node:path';
import { z } from 'zod';
import { NextResponse } from 'next/server';
import { openTicFile } from '@/lib/tic/fileOpen';
import { ticFilesFolder } from '@/lib/tic/tools/work';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ path: z.string().min(1).max(500), want: z.enum(['open', 'reveal']) });

/** Opens a Tic file in its own app on this Mac, or shows it in Finder. The Mac only: the phone's gateway never lets this through. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: { code: 'bad_request', message: 'Say which file, and open or reveal.' } }, { status: 400 });
  const folder = ticFilesFolder();
  const rel = path.isAbsolute(parsed.data.path) ? path.relative(folder, parsed.data.path) : parsed.data.path;
  const result = await openTicFile(folder, rel, parsed.data.want);
  if (!result.ok) {
    const gone = result.why.startsWith('That file');
    return NextResponse.json({ error: { code: gone ? 'gone' : 'open_failed', message: result.why } }, { status: gone ? 404 : 500 });
  }
  return NextResponse.json({ action: result.action });
}
