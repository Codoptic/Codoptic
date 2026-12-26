import { resumeGoals } from './goalResume';
import { setPaused, type PauseState } from './pauseSwitch';
import { refreshScheduler } from './schedules/scheduler';

/**
 * Turns Pause all on or off. Off wakes every held run where it was, lets due schedules run, and starts the runs a stopped
 * server left unfinished. Commands already running are not touched by either change.
 */
export async function pauseAll(paused: boolean): Promise<PauseState> {
  const state = setPaused(paused);
  if (!state.paused) {
    await refreshScheduler().catch((error: unknown) => console.error('[pause] schedules did not restart', error instanceof Error ? error.message : error));
    void resumeGoals(Date.now()).catch((error: unknown) => console.error('[pause] runs did not restart', error instanceof Error ? error.message : error));
  }
  return state;
}
