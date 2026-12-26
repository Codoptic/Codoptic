import { hasEnded, type RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { redactSecretText } from '@/lib/security/secrets';
import type { FeedTone, RecapLine } from './types';

/**
 * What happened on this Mac since a phone last looked: runs that ended, or that now wait for an answer. Read from the run
 * records only, so it costs no model call and says nothing that the records do not.
 */

const LINES_SHOWN = 30;
const TITLE_CHARS = 90;

const TONE_OF = { done: 'good', failed: 'bad', stopped: 'plain', interrupted: 'wait', waiting: 'wait' } as const;

function wordsFor(run: RunIndexRecord, title: string): string {
  if (run.state === 'waiting') return `Needs your answer: ${title}`;
  if (run.state === 'done') return run.needsLook ? `Finished, check the result: ${title}` : `Finished: ${title}`;
  if (run.state === 'failed') return `Failed: ${title}`;
  if (run.state === 'stopped') return `Stopped: ${title}`;
  return `Cut off: ${title}`;
}

/** One line per run, newest first. A run that is still working is not news yet. */
export function recapSince(records: readonly RunIndexRecord[], since: number): RecapLine[] {
  const lines: RecapLine[] = [];
  for (const run of records) {
    const waiting = run.state === 'waiting';
    // Asleep is work under way: it wakes by itself.
    if (run.state === 'asleep' || (!waiting && !hasEnded(run.state))) continue;
    const at = waiting ? run.updatedAt : (run.endedAt ?? run.updatedAt);
    if (at <= since) continue;
    const title = `${run.title.slice(0, TITLE_CHARS)} (${run.projectName})`;
    const tone: FeedTone = run.state === 'done' ? (run.needsLook ? 'wait' : 'good') : TONE_OF[run.state as keyof typeof TONE_OF];
    lines.push({ runId: run.runId, at, tone, text: wordsFor(run, redactSecretText(title)) });
  }
  return lines.sort((a, b) => b.at - a.at).slice(0, LINES_SHOWN);
}
