import type { Placed } from '@/lib/costudio/types';

/** The length of the whole film: the end of its last shot. */
export function filmSeconds(placed: Placed[]): number {
  const last = placed[placed.length - 1];
  return last ? last.start + last.seconds : 0;
}

/** Which shot is on at a time in the film, and how far into it. Past the end, it stays on the last frame. */
export function frameAt(placed: Placed[], t: number): { index: number; local: number } {
  if (placed.length === 0) return { index: -1, local: 0 };
  for (let i = placed.length - 1; i >= 0; i--) {
    const p = placed[i]!;
    if (t >= p.start) return { index: i, local: Math.min(t - p.start, p.seconds) };
  }
  return { index: 0, local: 0 };
}

/** The word being said at a time in a line, or -1 when none is (before, between or after the words). */
export function wordIndexAt(words: { start: number; end: number }[], local: number): number {
  return words.findIndex((w) => local >= w.start && local < w.end);
}
