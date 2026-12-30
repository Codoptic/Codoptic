import path from 'node:path';
import { z } from 'zod';
import { findModels } from '@/lib/speech/discover';
import { backendForThisMac } from '@/lib/speech/paths';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ folder: z.string().max(1000).optional() });

/** Looks for Whisper models in the usual folders, and in one folder the person typed. Reads names and sizes only. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const folder = parsed.data.folder?.trim() || undefined;
  if (folder && !path.isAbsolute(folder)) {
    return Response.json({ error: 'Type the full path to the folder, starting with /.' }, { status: 400 });
  }
  const scan = await findModels({ backend: backendForThisMac(), extraFolder: folder });
  return Response.json({ backend: backendForThisMac(), ...scan });
}
