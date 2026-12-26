import { z } from 'zod';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { pauseAll } from '@/lib/code-space/runtime/pauseAll';
import { readPauseState } from '@/lib/code-space/runtime/pauseSwitch';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const PauseSchema = z.object({ paused: z.boolean() }).strict();

/** Whether Pause all is on, and when it last changed. */
export async function GET() {
  return Response.json(readPauseState());
}

/** Turns Pause all on or off (pauseAll.ts). */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = PauseSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Say whether to pause (paused: true) or carry on (paused: false).' }, { status: 400 });
  return Response.json(await pauseAll(parsed.data.paused));
}
