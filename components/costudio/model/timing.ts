import type { Placed, Shot } from '@/lib/costudio/types';

/** The pause after a spoken line, before the next shot. */
export const BREATH_SECONDS = 0.5;
/** How long a crossfade shares with the shot before it. */
const CROSSFADE_SECONDS = 0.5;

/** Seconds a line takes to say at a rate in words a minute. */
export function spokenSeconds(line: string, wordsPerMinute: number): number {
  const words = line.trim().split(/\s+/).filter(Boolean).length;
  return words === 0 ? 0 : (words / wordsPerMinute) * 60;
}

/**
 * Where each shot sits in the finished film. A shot is as long as asked, or as long as its spoken line plus a breath when
 * that is longer. The renderer and the screen both read this; it is the one place the rule lives on this screen.
 */
export function placeShots(shots: Shot[], wordsPerMinute: number): Placed[] {
  let start = 0;
  return shots.map((shot, i) => {
    const spoken = spokenSeconds(shot.line, wordsPerMinute);
    const seconds = spoken > 0 ? Math.max(shot.seconds, spoken + BREATH_SECONDS) : shot.seconds;
    const overlap = i > 0 && shot.cut === 'crossfade' ? CROSSFADE_SECONDS : 0;
    const words = spreadWords(shot.line, spoken);
    const placed = { shot: shot.id, start, seconds, overlap, words };
    start += seconds;
    return placed;
  });
}

function spreadWords(line: string, spoken: number): Placed['words'] {
  const list = line.trim().split(/\s+/).filter(Boolean);
  if (list.length === 0) return [];
  const each = spoken / list.length;
  return list.map((text, k) => ({ text, start: k * each, end: (k + 1) * each }));
}

/** The note under a spoken line that is longer than its shot, or null when it fits. */
export function lengthNote(shot: Shot, wordsPerMinute: number): string | null {
  const spoken = spokenSeconds(shot.line, wordsPerMinute);
  if (spoken <= shot.seconds) return null;
  return `${spoken.toFixed(1)} of ${shot.seconds} s: the shot will be longer`;
}
