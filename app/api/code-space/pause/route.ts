import { z } from 'zod';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { resumeGoals } from '@/lib/code-space/runtime/goalResume';
import { readPauseState, setPaused } from '@/lib/code-space/runtime/pauseSwitch';
import { refreshScheduler } from '@/lib/code-space/runtime/schedules/scheduler';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const PauseSchema = z.object({ paused: z.boolean() }).strict();

/** Whether Pause all is on, and when it last changed. */
export async function GET() {
  return Response.json(readPauseState());
}

/**
 * Turns Pause all on or off. Off wakes every held run where it was, lets due schedules run, and starts the runs a stopped
 * server left unfinished. Commands already running are not touched by either change.
 */
export async function POST(req: Request) {
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;
  const read = await readJsonBody(req, BODY_LIMITS.agent);
  if (!read.ok) return read.response;
  const parsed = PauseSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Say whether to pause (paused: true) or carry on (paused: false).' }, { status: 400 });
  const state = setPaused(parsed.data.paused);
  if (!state.paused) {
    await refreshScheduler().catch((error: unknown) => console.error('[pause] schedules did not restart', error instanceof Error ? error.message : error));
    void resumeGoals(Date.now()).catch((error: unknown) => console.error('[pause] runs did not restart', error instanceof Error ? error.message : error));
  }
  return Response.json(state);
}
