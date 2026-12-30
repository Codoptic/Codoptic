import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { SPEECH_ENGINES, readSpeechSettings, writeSpeechSettings } from '@/lib/speech/settings';
import { stopLocalSpeech } from '@/lib/speech/local';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A Hugging Face repository name, such as mlx-community/whisper-small-mlx. */
const REPO = /^[\w.-]+\/[\w.-]+$/;

const Body = z.strictObject({
  engine: z.enum(SPEECH_ENGINES).optional(),
  model: z.string().max(500).nullable().optional(),
});

export async function GET() {
  return Response.json(readSpeechSettings());
}

/** Saves the engine and, when given, the model. A model must be a folder or file that exists, or a repository name. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const model = parsed.data.model?.trim() || null;
  if (model && !(path.isAbsolute(model) ? existsSync(model) && (statSync(model).isDirectory() || model.endsWith('.bin')) : REPO.test(model))) {
    return Response.json({ error: 'That model could not be found. Choose one from the list, or a model folder that exists.' }, { status: 400 });
  }
  const before = readSpeechSettings();
  const next = writeSpeechSettings({ ...(parsed.data.engine ? { engine: parsed.data.engine } : {}), ...(parsed.data.model !== undefined ? { model } : {}) });
  if (next.model !== before.model) stopLocalSpeech();
  return Response.json(next);
}
