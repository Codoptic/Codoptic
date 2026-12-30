/**
 * The actions behind the Watching list: pause and resume a keep-tidy rule or a watch, stop a rule, and put back a tidy-up.
 * They are called from the same Tic action route as the other Tic actions, so they have the same checks and rights.
 */
import { setWatchEnabled, removeWatch } from './watches';
import { setKeepTidyPaused, stopKeepTidy } from './tidy/keepTidy';
import { undoRun } from './tidy/apply';

export const pauseRule = (id: string) => setKeepTidyPaused(id, true);
export const resumeRule = (id: string) => setKeepTidyPaused(id, false);
export const stopRule = (id: string) => stopKeepTidy(id);
export const pauseWatch = (ticId: string, id: string) => setWatchEnabled(ticId, id, false);
export const resumeWatch = (ticId: string, id: string) => setWatchEnabled(ticId, id, true);
export const stopWatch = (ticId: string, id: string) => removeWatch(ticId, id);

/** Puts a tidy-up back. Refused as a whole when the undo window has passed or the run is unknown; nothing is guessed. */
export async function putBackTidyUp(runId: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const report = await undoRun(runId);
    const kept = report.kept.length ? ` ${report.kept.length} could not go back: ${report.kept.map((item) => `${item.name} (${item.why})`).slice(0, 5).join('; ')}.` : '';
    return { ok: true, text: `Put back ${report.restored} file${report.restored === 1 ? '' : 's'}.${kept}` };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
