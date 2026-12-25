import { getEventStore } from './eventStore';
import { helpersForRun, helperViewsFromEvents, type HelperView } from './helperBoard';
import { getRunAbortSignal } from './runAbortRegistry';

export type HelperRow = HelperView & { report?: string };

/** A helper id as the runtime makes it: `h<number>`. Anything else is refused before it reaches a lookup. */
export const HELPER_ID = /^h[0-9]{1,6}$/;

/**
 * A run's background helpers for the panel: the live run's own records, or, for a run that is no longer live, what its
 * events say (a helper that never recorded its end is `cut_off`). Shared by the helper routes.
 */
export async function helperSnapshot(runId: string): Promise<{ live: boolean; helpers: HelperRow[] }> {
  const live = getRunAbortSignal(runId)?.aborted === false;
  const controls = helpersForRun(runId);
  if (controls) {
    await controls.ready?.();
    const helpers = controls.views().map((view) => ({ ...view, report: controls.report(view.id) }));
    return { live, helpers };
  }
  const events = await getEventStore().list(runId, 0);
  return { live, helpers: helperViewsFromEvents(events) };
}
