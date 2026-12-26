import type { FeedItem, FeedTone, NeedView } from './types';

/**
 * The card at the top of a run the phone was away from: what changed, the last check, and what the run waits for. Built
 * only from the feed items newer than the last time this phone looked, so it says nothing the feed does not.
 */

export interface RunRecap {
  /** Distinct files the run made or changed while the phone was away. */
  files: string[];
  check?: { text: string; tone: FeedTone };
  /** Who or what the run is waiting on, in a few words. */
  waits?: string;
}

const WAITS: Record<NeedView['kind'], string> = {
  approval: 'your approval',
  question: 'your answer',
  review: 'you to keep or undo its changes',
  plan: 'you to approve the plan',
  interrupted: 'you to tell it to go on',
};

/** What the run waits for, from the needs on this Mac that name it. Null when it waits for nothing. */
export function waitsFor(needs: readonly NeedView[]): string | undefined {
  const first = needs[0];
  return first ? WAITS[first.kind] : undefined;
}

export const FILE_SHOWN = 3;

/** The recap, or null when nothing newer than `since` needs saying. Same input, same output. */
export function runRecap(items: readonly FeedItem[], since: number, waits?: string): RunRecap | null {
  const away = items.filter((item) => item.at > since);
  const files = [...new Set(away.filter((item) => item.kind === 'file').map((item) => item.text))];
  const last = [...away].reverse().find((item) => item.kind === 'check');
  const check = last ? { text: last.text, tone: last.tone ?? 'plain' } : undefined;
  if (!files.length && !check && !waits) return null;
  return { files, ...(check ? { check } : {}), ...(waits ? { waits } : {}) };
}
