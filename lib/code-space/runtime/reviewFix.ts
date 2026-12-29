import { startDetachedRun } from './detachedRun';
import { buildFixPrompt, parseFixResults, ticketedIndexes, type FixStatus } from './reviewFixPlan';
import { listActiveRuns } from './runClients';
import { hasEnded, readRunRecord } from './runIndex';
import { loadSessionThread } from './sessionThreadStore';
import { listReviews, loadReview, reviewStore, type CodeReview, type FixAutonomy } from './codeReview';

/**
 * "Fix" for a finished review: one coding run in the review's project, given exactly the findings the person left ticked.
 * The run checks each one against the code and may refuse it with a reason. Its answer is read back when someone looks at
 * the review, from the run's own record, so nothing is held in memory and a reload or a restart loses nothing.
 */

const starting = new Set<string>();

export type FixStart = { ok: true; runId: string } | { ok: false; error: string; busy?: true };

/** The less free of two approval levels. A fix never gets more freedom than the review was started with, or than the device asking for it. */
export function stricterAutonomy(a: FixAutonomy, b: FixAutonomy): FixAutonomy {
  return a === 'suggest_only' || b === 'suggest_only' ? 'suggest_only' : 'auto_safe_tools';
}

/**
 * Starts the fixing run for the ticked findings. Refuses when nothing is ticked, or a fix is already going.
 * The approval setting is the stricter of the one stored on the review when it was started (a review stored before the setting
 * existed counts as suggest-only) and the asking device's level, when a device asks. It is kept on the fix record, so a later
 * look from another device does not change it.
 */
export async function startFix(id: string, start: typeof startDetachedRun = startDetachedRun, device?: FixAutonomy): Promise<FixStart> {
  if (starting.has(id)) return { ok: false, busy: true, error: 'A fix is already starting for this review.' };
  starting.add(id);
  try {
    const review = await loadReview(id);
    if (!review) return { ok: false, error: 'There is no such review.' };
    if (review.state !== 'done') return { ok: false, error: 'The review has not finished yet.' };
    if (review.fix?.state === 'working') return { ok: false, busy: true, error: 'A fix is already running for this review.' };
    const indexes = ticketedIndexes(review.findings);
    if (!indexes.length) return { ok: false, error: 'No finding is ticked. Tick the ones to fix, then try again.' };
    const stored: FixAutonomy = review.autonomy ?? 'suggest_only';
    const level: FixAutonomy = device ? stricterAutonomy(stored, device) : stored;
    const prompt = buildFixPrompt({ reviewTitle: review.title, findings: indexes.map((index) => ({ index, ...review.findings[index]! })) });
    const started = await start({
      projectRoot: review.projectRoot,
      projectName: review.projectName,
      prompt,
      mode: 'code',
      autonomy: level,
      ...(review.sessionId ? { startedBy: review.sessionId } : {}),
    });
    if (!started.ok) return { ok: false, error: started.error };
    // The run's own session, so the review can open it. The record exists as soon as the run has started.
    const runSession = (await readRunRecord(started.runId, () => true))?.sessionId;
    await reviewStore.update(id, (record) => {
      record.fix = { state: 'working', runId: started.runId, indexes, startedAt: Date.now(), autonomy: level, ...(runSession ? { sessionId: runSession } : {}) };
      for (const index of indexes) {
        const item = record.findings[index];
        if (item) Object.assign(item, { fixStatus: undefined, fixReason: undefined });
      }
    });
    return { ok: true, runId: started.runId };
  } finally {
    starting.delete(id);
  }
}

/**
 * Starts the fix a `--fix` review asked for, once it has finished. A refusal is recorded as failed, so the list does not try
 * again on every look; a refusal because another start is under way is not recorded at all.
 */
export async function autoFixAfterReview(id: string, start: typeof startDetachedRun = startDetachedRun): Promise<void> {
  const review = await loadReview(id);
  if (!review || review.state !== 'done' || !review.fixOnFinish || review.fix) return;
  const started = await startFix(id, start);
  if (started.ok || started.busy) return;
  await reviewStore.update(id, (record) => {
    // Only a record with no fix yet takes the failure: a fix that another caller started is never overwritten.
    if (!record.fix) record.fix = { state: 'failed', indexes: [], startedAt: Date.now(), endedAt: Date.now(), error: started.error };
  });
}

/** The answer of a run: the text of its last assistant turn, from the thread the run kept. */
async function answerOf(sessionId: string, projectRoot: string): Promise<string> {
  const thread = await loadSessionThread(sessionId, projectRoot);
  const last = thread?.messages.filter((message) => message.role === 'assistant').at(-1);
  return typeof last?.content === 'string' ? last.content : '';
}

/**
 * Brings a review up to date with its fixing run: when the run has ended, each finding it was given gets what it said.
 * A finding the answer does not mention is said so, not marked fixed. Also starts a `--fix` run that is due.
 */
export async function settleReview(review: CodeReview): Promise<CodeReview> {
  // The fallback for a `--fix` review whose start was lost (a restart while it was ending). The start itself happens on the server.
  if (review.state === 'done' && review.fixOnFinish && !review.fix && !starting.has(review.id)) {
    await autoFixAfterReview(review.id);
    return (await loadReview(review.id)) ?? review;
  }
  if (!review.fix || review.fix.state !== 'working') return review;
  if (!review.fix.runId) return review;
  const run = await readRunRecord(review.fix.runId, (id) => listActiveRuns().some((active) => active.runId === id));
  if (!run) {
    await reviewStore.update(review.id, (record) => Object.assign(record.fix!, { state: 'failed', error: 'The fixing run could not be found.', endedAt: Date.now() }));
    return (await loadReview(review.id)) ?? review;
  }
  if (!review.fix.sessionId) await reviewStore.update(review.id, (record) => { if (record.fix && !record.fix.sessionId) record.fix.sessionId = run.sessionId; });
  if (!hasEnded(run.state)) return review;
  const indexes = review.fix.indexes;
  const results = run.state === 'done' ? parseFixResults(await answerOf(run.sessionId, run.projectRoot), indexes.length) : new Map<number, { status: FixStatus; reason?: string }>();
  const failed = run.state !== 'done';
  await reviewStore.update(review.id, (record) => {
    indexes.forEach((index, at) => {
      const item = record.findings[index];
      if (!item) return;
      const result = results.get(at);
      if (result) Object.assign(item, { fixStatus: result.status, fixReason: result.reason });
      else Object.assign(item, { fixStatus: 'not_fixed', fixReason: failed ? (run.note ?? 'The fixing run stopped before it reached this finding.') : 'The fixing run did not say what became of this finding.' });
    });
    Object.assign(record.fix!, failed ? { state: 'failed', error: run.note ?? 'The fixing run did not finish.', endedAt: Date.now() } : { state: 'done', endedAt: Date.now() });
  });
  return (await loadReview(review.id)) ?? review;
}

export async function loadReviewView(id: string): Promise<CodeReview | null> {
  const review = await loadReview(id);
  return review ? settleReview(review) : null;
}

export async function listReviewViews(): Promise<CodeReview[]> {
  const all = await listReviews();
  return Promise.all(all.map((review) => settleReview(review)));
}

/** Ticks or unticks one finding for Fix. Refused while a fix is running, so the run's list does not change under it. */
export async function setFindingTicked(id: string, index: number, ticked: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const review = await loadReview(id);
  if (!review) return { ok: false, error: 'There is no such review.' };
  if (review.fix?.state === 'working') return { ok: false, error: 'A fix is running. Its list cannot change until it finishes.' };
  const item = review.findings[index];
  if (!item) return { ok: false, error: 'There is no such finding.' };
  if (item.ruling !== 'real') return { ok: false, error: 'This finding was ruled out, so it cannot be fixed.' };
  await reviewStore.update(id, (record) => {
    Object.assign(record.findings[index]!, { unticked: !ticked });
  });
  return { ok: true };
}
