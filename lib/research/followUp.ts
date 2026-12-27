import type { ProviderSession } from '@/lib/agent/providers';
import { liveSearchAndRead, modelFromSession } from './model';
import { isRunning, startResearch, type RunHandle } from './runs';
import { describeError } from './text';
import type { ResearchRecord } from './types';

/** The reason a report cannot be followed up yet, or null when it can. Checked before anything else is asked of the person. */
export function followUpRefusal(record: Pick<ResearchRecord, 'id' | 'status'>): string | null {
  return isRunning(record.id) || record.status === 'running' ? 'Wait for this report to finish before asking a follow-up.' : null;
}

export type FollowUpStart = { ok: true; handle: RunHandle } | { ok: false; status: 409 | 500; error: string };

/**
 * A follow-up to a report: a new report that continues this one, on the model it is given. Only a report that is not
 * running can be followed up. The Mac and the phone both start it here, so the rule is kept in one place.
 */
export function startFollowUp(record: ResearchRecord, question: string, session: ProviderSession): FollowUpStart {
  const refused = followUpRefusal(record);
  if (refused) return { ok: false, status: 409, error: refused };
  try {
    const handle = startResearch({ question, parent: record, ranOn: { providerId: session.id, model: session.model }, deps: { model: modelFromSession(session), ...liveSearchAndRead() } });
    return { ok: true, handle };
  } catch (error) {
    return { ok: false, status: 500, error: describeError(error) };
  }
}
