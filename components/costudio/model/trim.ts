import { LIMITS } from '@/lib/costudio/types';
import type { Shot } from '@/lib/costudio/types';

/** Seconds a trim moves by from the keyboard. */
export const TRIM_STEP = 0.1;

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The shortest a shot may be trimmed to: the length its line needs (the spoken line and a breath), or the shot minimum. A shot
 * with no line, or whose line a split carries into the next shot, has only the shot minimum.
 */
export function trimFloor(shot: Shot, lineSeconds: number | null): number {
  if (lineSeconds === null || shot.carry !== undefined) return LIMITS.shotSeconds.min;
  return Math.max(LIMITS.shotSeconds.min, round1(lineSeconds));
}

/**
 * Moves a shot's end by a step, and stops where the line needs the time. Returns the length it stops at and, when the
 * line stopped it, the words to show: the handle never lengthens a line silently and never cuts it.
 */
export function stepTrim(seconds: number, delta: number, floor: number): { seconds: number; note: string | null } {
  const wanted = round1(seconds + delta);
  const length = Math.min(LIMITS.shotSeconds.max, Math.max(floor, wanted));
  if (delta < 0 && wanted < floor) return { seconds: round1(floor), note: `The voice needs ${round1(floor)} s` };
  return { seconds: round1(length), note: null };
}
