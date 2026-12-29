'use client';

import React, { useState } from 'react';

/** Talk between two steps longer than this is folded: some models write their thinking there as ordinary text. */
export const ASIDE_LIMIT = 600;

/** Code, a diagram, a table or a heading is something made for the reader, not thinking, wherever in the turn it was said. */
const MADE_TO_READ = /^\s{0,3}(?:```|~~~|#{1,6}\s|\|.*\|)/m;

/**
 * The ids of long messages that more words follow in the same turn. The last message of a turn is the answer, so it is never
 * folded, and neither is one still being written.
 */
export function longAsides(items: ReadonlyArray<{ id: string; said: 'person' | 'agent' | 'other'; text?: string }>): Set<string> {
  const folded = new Set<string>();
  let moreFollows = false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.said === 'person') moreFollows = false;
    if (item.said !== 'agent') continue;
    if (moreFollows && item.text && item.text.length > ASIDE_LIMIT && !MADE_TO_READ.test(item.text)) folded.add(item.id);
    moreFollows = true;
  }
  return folded;
}

/** The last message of each turn, which is its answer: the one to rate. What was said between the steps is not a reply. */
export function answersOf(items: ReadonlyArray<{ id: string; said: 'person' | 'agent' | 'other' }>): Set<string> {
  const answers = new Set<string>();
  let last: string | undefined;
  for (const item of items) {
    if (item.said === 'agent') last = item.id;
    if (item.said !== 'person') continue;
    if (last) answers.add(last);
    last = undefined;
  }
  return last ? answers.add(last) : answers;
}

/** Long talk between steps: its first lines, then all of it on request. Nothing is removed. */
export function FoldedAside({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <div className={open ? undefined : 'max-h-[4.5rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_40%,transparent)]'} inert={!open}>{children}</div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ui-row -ml-2 inline-flex min-h-9 items-center rounded-lg px-2 text-[13px] text-ink-400 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{open ? 'Show less' : 'Show all'}</button>
    </div>
  );
}
